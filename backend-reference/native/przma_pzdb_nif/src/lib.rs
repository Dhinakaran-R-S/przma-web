// native/przma_pzdb_nif/src/lib.rs
//
// Real LanceDB-backed NIF for PRZMA.PzDb.NIF.
//
// pzdb_provision_table / pzdb_upsert / pzdb_read_many do genuine Lance writes/reads
// against the `files` schema, producing  {dir}/files.lance/  where
//   dir = {root}/{sanitized_did}/files/{space}   (resolved by Namespace in Elixir)
// The other 5 functions stay as stubs ONLY so the module loads — every #[rustler::nif]
// here must match a `def` of the same name+arity in lib/przma/pzdb/nif.ex.
//
// Modeled line-for-line on the proven przma-files/src/store.rs (lancedb 0.9,
// arrow 52.2.0). NOT compiled in the assistant's sandbox — build it in your
// container. If `mix compile` dies inside the `lance` crate with a type-recursion
// overflow, bump lancedb to "0.10" and arrow-* to "53" (the connect/open_table/
// add/query API used here is unchanged across 0.9 -> 0.10).
//
// S3: lancedb reads AWS_ENDPOINT / AWS_DEFAULT_REGION / AWS_ACCESS_KEY_ID /
// AWS_SECRET_ACCESS_KEY from the OS env. Export them before `mix phx.server`.

use std::sync::{Arc, OnceLock};

use rustler::{Error as NifError, NifResult};
use serde_json::{json, Value};
use tokio::runtime::Runtime;

use arrow_array::{
    BooleanArray, FixedSizeListArray, Float32Array, Int32Array, Int64Array,
    RecordBatch, RecordBatchIterator, StringArray,
};
use arrow_schema::{DataType, Field, Fields, Schema};
use futures::TryStreamExt;
use lancedb::connect;
use lancedb::query::{ExecutableQuery, QueryBase};
use lancedb::Table;

const EMBEDDING_DIM: i32 = 768;

// One shared multi-thread runtime for all NIF calls (do NOT build one per call).
fn rt() -> &'static Runtime {
    static RT: OnceLock<Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("tokio runtime")
    })
}

fn err<E: std::fmt::Display>(e: E) -> NifError {
    NifError::Term(Box::new(e.to_string()))
}

fn now_micros() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros())
        .unwrap_or(0)
}

// Canonical 22-column files schema (identical to schema.rs `local_file_schema`).
fn files_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id", DataType::Utf8, false),
        Field::new("did", DataType::Utf8, false),
        Field::new("space", DataType::Utf8, false),
        Field::new("name", DataType::Utf8, false),
        Field::new("path", DataType::Utf8, false),
        Field::new("mime_type", DataType::Utf8, false),
        Field::new("size_bytes", DataType::Int64, false),
        Field::new("content_cas", DataType::Utf8, false),
        Field::new("thumbnail_cas", DataType::Utf8, true),
        Field::new("versions_json", DataType::Utf8, false),
        Field::new("current_version", DataType::Int32, false),
        Field::new("tags_json", DataType::Utf8, false),
        Field::new("source_uri", DataType::Utf8, true),
        Field::new(
            "embedding",
            DataType::FixedSizeList(
                Arc::new(Field::new("item", DataType::Float32, false)),
                EMBEDDING_DIM,
            ),
            false,
        ),
        Field::new("is_public", DataType::Boolean, false),
        Field::new("is_encrypted", DataType::Boolean, false),
        Field::new("upload_status", DataType::Utf8, false),
        Field::new("chunk_count", DataType::Int32, true),
        Field::new("chunks_received", DataType::Int32, true),
        Field::new("created_at", DataType::Int64, false),
        Field::new("updated_at", DataType::Int64, false),
        Field::new("synced", DataType::Boolean, false),
    ])))
}

// Insert after files_schema() — additive
fn activity_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",            DataType::Utf8,  false),
        Field::new("owner_did",     DataType::Utf8,  false),
        Field::new("actor",         DataType::Utf8,  false),
        Field::new("activity_type", DataType::Utf8,  false),
        Field::new("space",         DataType::Utf8,  false),
        Field::new("object_id",     DataType::Utf8,  true),
        Field::new("object_cas",    DataType::Utf8,  true),
        Field::new("object_name",   DataType::Utf8,  true),
        Field::new("to_json",       DataType::Utf8,  false),
        Field::new("raw_json",      DataType::Utf8,  false),
        Field::new("status",        DataType::Utf8,  false),
        Field::new("created_at",    DataType::Int64, false),
        Field::new("saved_file_id", DataType::Utf8,  true),
        Field::new("user_type",     DataType::Utf8,  false),  // NEW — "person" | "agent"
    ])))
}

// CAS metadata index. One row per unique blob hash; ref_count tracks how many
// file records reference the blob (dedup + GC). Persists to cas_meta.lance.
fn cas_meta_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",         DataType::Utf8,  false),
        Field::new("hash",       DataType::Utf8,  false),
        Field::new("cas_uri",    DataType::Utf8,  false),
        Field::new("uri",        DataType::Utf8,  true),
        Field::new("uri_type",   DataType::Utf8,  true),
        Field::new("s3_uri",     DataType::Utf8,  true),
        Field::new("space",      DataType::Utf8,  false),
        Field::new("did",        DataType::Utf8,  false),
        Field::new("ref_count",  DataType::Int64, false),
        Field::new("size_bytes", DataType::Int64, false),
        Field::new("created_at", DataType::Int64, false),
        Field::new("updated_at", DataType::Int64, false),
    ])))
}

// One profile row per DID. Folds OTP + password-reset fields into the same
// row (same shape as Postgres `users` did) since there's only ever one
// profile per DID. Persists to auth.lance.
fn auth_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",                     DataType::Utf8,    false), // = did
        Field::new("did",                    DataType::Utf8,    false),
        Field::new("nickname",               DataType::Utf8,    false),
        Field::new("email",                  DataType::Utf8,    true),
        Field::new("name",                   DataType::Utf8,    true),
        Field::new("bio",                    DataType::Utf8,    true),
        Field::new("avatar",                 DataType::Utf8,    true),
        Field::new("password_hash",          DataType::Utf8,    false),
        Field::new("is_active",              DataType::Boolean, false),
        Field::new("is_admin",               DataType::Boolean, false),
        Field::new("is_moderator",           DataType::Boolean, false),
        Field::new("is_verified",            DataType::Boolean, false),
        Field::new("is_private",             DataType::Boolean, false), // NEW — default true
        Field::new("otp_code",               DataType::Utf8,    true),
        Field::new("otp_expires_at",         DataType::Int64,   true),
        Field::new("otp_attempts",           DataType::Int32,   false),
        Field::new("reset_token",            DataType::Utf8,    true),
        Field::new("reset_token_expires_at", DataType::Int64,   true),
        Field::new("reset_token_attempts",   DataType::Int32,   false),
        Field::new("created_at",             DataType::Int64,   false),
        Field::new("updated_at",             DataType::Int64,   false),
    ])))
}

// One row per login. Only needed for revoke/logout — never on the read path
// that verifies a request (that's pure Phoenix.Token math). Persists to
// sessions.lance.
fn sessions_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",             DataType::Utf8,    false), // session id
        Field::new("did",            DataType::Utf8,    false),
        Field::new("device",         DataType::Utf8,    true),
        Field::new("ip_address",     DataType::Utf8,    true),
        Field::new("user_agent",     DataType::Utf8,    true),
        Field::new("issued_at",      DataType::Int64,   false),
        Field::new("last_active_at", DataType::Int64,   true),
        Field::new("revoked_at",     DataType::Int64,   true),
    ])))
}

fn json_to_auth_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so   = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let b    = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
    let i64o = |k: &str| v.get(k).and_then(Value::as_i64);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    let i32v = |k: &str| v.get(k).and_then(Value::as_i64).map(|n| n as i32).unwrap_or(0);

    RecordBatch::try_new(
        auth_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("did")])),
            Arc::new(StringArray::from(vec![s("nickname")])),
            Arc::new(StringArray::from(vec![so("email")])),
            Arc::new(StringArray::from(vec![so("name")])),
            Arc::new(StringArray::from(vec![so("bio")])),
            Arc::new(StringArray::from(vec![so("avatar")])),
            Arc::new(StringArray::from(vec![s("password_hash")])),
            Arc::new(BooleanArray::from(vec![b("is_active")])),
            Arc::new(BooleanArray::from(vec![b("is_admin")])),
            Arc::new(BooleanArray::from(vec![b("is_moderator")])),
            Arc::new(BooleanArray::from(vec![b("is_verified")])),
            Arc::new(BooleanArray::from(vec![{
                match v.get("is_private").and_then(Value::as_bool) {
                    Some(val) => val,
                    None => true, // default true — matches account_settings_visibility_toggle spec
                }
            }])),
            Arc::new(StringArray::from(vec![so("otp_code")])),
            Arc::new(Int64Array::from(vec![i64o("otp_expires_at")])),
            Arc::new(Int32Array::from(vec![i32v("otp_attempts")])),
            Arc::new(StringArray::from(vec![so("reset_token")])),
            Arc::new(Int64Array::from(vec![i64o("reset_token_expires_at")])),
            Arc::new(Int32Array::from(vec![i32v("reset_token_attempts")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
            Arc::new(Int64Array::from(vec![i64v("updated_at")])),
        ],
    )
    .map_err(err)
}

fn json_to_sessions_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so   = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let i64o = |k: &str| v.get(k).and_then(Value::as_i64);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);

    RecordBatch::try_new(
        sessions_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("did")])),
            Arc::new(StringArray::from(vec![so("device")])),
            Arc::new(StringArray::from(vec![so("ip_address")])),
            Arc::new(StringArray::from(vec![so("user_agent")])),
            Arc::new(Int64Array::from(vec![i64v("issued_at")])),
            Arc::new(Int64Array::from(vec![i64o("last_active_at")])),
            Arc::new(Int64Array::from(vec![i64o("revoked_at")])),
        ],
    )
    .map_err(err)
}

fn circle_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",                    DataType::Utf8,    false), // = circle_id
        Field::new("owner_did",              DataType::Utf8,    false),
        Field::new("name",                   DataType::Utf8,    false),
        Field::new("visibility",             DataType::Utf8,    false), // NEW — "private" | "public"
        Field::new("member_count",           DataType::Int64,   false),
        Field::new("follower_count",         DataType::Int64,   false), // NEW
        Field::new("invite_code",            DataType::Utf8,    false),
        Field::new("invite_link",            DataType::Utf8,    false),
        Field::new("join_approval_required", DataType::Boolean, false),
        Field::new("max_members",            DataType::Int64,   false),
        Field::new("created_at",             DataType::Int64,   false),
        Field::new("updated_at",             DataType::Int64,   false),
    ])))
}

fn circle_member_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",         DataType::Utf8,  false), // "{circle_id}:{member_did}"
        Field::new("circle_id",  DataType::Utf8,  false),
        Field::new("member_did", DataType::Utf8,  false),
        Field::new("owner_did",  DataType::Utf8,  false),
        Field::new("contact_id", DataType::Utf8,  true),  // NEW — nullable (null while pending)
        Field::new("join_method",DataType::Utf8,  true),  // NEW — "direct_add" | "link_approved" | "owner"
        Field::new("role",       DataType::Utf8,  true),  // null while pending
        Field::new("status",     DataType::Utf8,  false), // pending | active | removed
        Field::new("invited_by", DataType::Utf8,  true),
        Field::new("joined_at",  DataType::Int64, false),
        Field::new("updated_at", DataType::Int64, false),
    ])))
}

fn circle_follower_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",          DataType::Utf8,  false), // "{circle_id}:{follower_did}"
        Field::new("circle_id",   DataType::Utf8,  false),
        Field::new("follower_did",DataType::Utf8,  false),
        Field::new("contact_id",  DataType::Utf8,  true),  // null until suggestion approved
        Field::new("followed_at", DataType::Int64, false),
    ])))
}

fn json_to_circle_follower_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so   = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        circle_follower_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("circle_id")])),
            Arc::new(StringArray::from(vec![s("follower_did")])),
            Arc::new(StringArray::from(vec![so("contact_id")])),
            Arc::new(Int64Array::from(vec![i64v("followed_at")])),
        ],
    ).map_err(err)
}

// NEW — directory-scoped table (przma-directory/circles/circle_public_index),
// written by CircleSync.maybe_index_public/5 for every public circle. Not
// specified in IMPLEMENTATION_GUIDE.md §1 despite being referenced in §1.5 —
// row shape here matches exactly what §3.1's maybe_index_public/5 writes.
fn circle_public_index_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",         DataType::Utf8,  false), // = circle_id
        Field::new("circle_id",  DataType::Utf8,  false),
        Field::new("owner_did",  DataType::Utf8,  false),
        Field::new("name",       DataType::Utf8,  false),
        Field::new("status",     DataType::Utf8,  false), // active | hidden
        Field::new("created_at", DataType::Int64, false),
    ])))
}

fn json_to_circle_public_index_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        circle_public_index_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("circle_id")])),
            Arc::new(StringArray::from(vec![s("owner_did")])),
            Arc::new(StringArray::from(vec![s("name")])),
            Arc::new(StringArray::from(vec![s("status")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
        ],
    ).map_err(err)
}

// NEW — person-to-person follow (follow_a_person_flow.png). Written to BOTH
// the follower's and the target's vault (see Follows.follow/2 in
// lib/przma/social/follows.ex) so each side can read their own copy without
// cross-vault reads.
fn person_follow_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",           DataType::Utf8,  false), // "{follower_did}:{target_did}"
        Field::new("follower_did", DataType::Utf8,  false),
        Field::new("target_did",   DataType::Utf8,  false),
        Field::new("status",       DataType::Utf8,  false), // active | pending | denied
        Field::new("created_at",   DataType::Int64, false),
        Field::new("updated_at",   DataType::Int64, false),
    ])))
}

fn json_to_person_follow_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        person_follow_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("follower_did")])),
            Arc::new(StringArray::from(vec![s("target_did")])),
            Arc::new(StringArray::from(vec![s("status")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
            Arc::new(Int64Array::from(vec![i64v("updated_at")])),
        ],
    ).map_err(err)
}

fn circle_invite_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",          DataType::Utf8,  false), // = invite_code
        Field::new("invite_code", DataType::Utf8,  false),
        Field::new("circle_id",   DataType::Utf8,  false),
        Field::new("owner_did",   DataType::Utf8,  false),
        Field::new("created_at",  DataType::Int64, false),
    ])))
}

fn circle_pin_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",         DataType::Utf8,  false),
        Field::new("circle_id",  DataType::Utf8,  false),
        Field::new("message_id", DataType::Utf8,  false),
        Field::new("pinned_by",  DataType::Utf8,  false),
        Field::new("pinned_at",  DataType::Int64, false),
        Field::new("status",     DataType::Utf8,  true),
    ])))
}

fn json_to_circle_pin_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so   = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        circle_pin_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("circle_id")])),
            Arc::new(StringArray::from(vec![s("message_id")])),
            Arc::new(StringArray::from(vec![s("pinned_by")])),
            Arc::new(Int64Array::from(vec![i64v("pinned_at")])),
            Arc::new(StringArray::from(vec![so("status")])),
        ],
    ).map_err(err)
}

fn json_to_circle_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let b    = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        circle_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("owner_did")])),
            Arc::new(StringArray::from(vec![s("name")])),
            Arc::new(StringArray::from(vec![{
                let vis = s("visibility");
                if vis.is_empty() { "private".to_string() } else { vis }
            }])),
            Arc::new(Int64Array::from(vec![i64v("member_count")])),
            Arc::new(Int64Array::from(vec![i64v("follower_count")])),
            Arc::new(StringArray::from(vec![s("invite_code")])),
            Arc::new(StringArray::from(vec![s("invite_link")])),
            Arc::new(BooleanArray::from(vec![b("join_approval_required")])),
            Arc::new(Int64Array::from(vec![i64v("max_members")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
            Arc::new(Int64Array::from(vec![i64v("updated_at")])),
        ],
    ).map_err(err)
}

fn json_to_circle_member_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so   = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        circle_member_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("circle_id")])),
            Arc::new(StringArray::from(vec![s("member_did")])),
            Arc::new(StringArray::from(vec![s("owner_did")])),
            Arc::new(StringArray::from(vec![so("contact_id")])),
            Arc::new(StringArray::from(vec![so("join_method")])),
            Arc::new(StringArray::from(vec![so("role")])),
            Arc::new(StringArray::from(vec![s("status")])),
            Arc::new(StringArray::from(vec![so("invited_by")])),
            Arc::new(Int64Array::from(vec![i64v("joined_at")])),
            Arc::new(Int64Array::from(vec![i64v("updated_at")])),
        ],
    ).map_err(err)
}

fn contact_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",                    DataType::Utf8,    false),
        Field::new("owner_did",             DataType::Utf8,    false),
        Field::new("entity_type",           DataType::Utf8,    false), // person | company | agent
        Field::new("contact_ref",           DataType::Utf8,    false),
        Field::new("contact_ref_type",      DataType::Utf8,    false), // did | agent_id
        Field::new("contact_type_id",       DataType::Utf8,    true),  // null = unclassified
        Field::new("is_emergency_contact",  DataType::Boolean, false),
        Field::new("company_name",          DataType::Utf8,    true),
        Field::new("source",                DataType::Utf8,    false), // manual|lookup|agent|invite|follow
        Field::new("status",                DataType::Utf8,    false), // active|pending|removed
        Field::new("created_at",            DataType::Int64,   false),
        Field::new("updated_at",            DataType::Int64,   false),
    ])))
}

fn contact_type_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",          DataType::Utf8,    false),
        Field::new("owner_did",   DataType::Utf8,    true),  // null = built-in system type
        Field::new("name",        DataType::Utf8,    false),
        Field::new("description", DataType::Utf8,    true),
        Field::new("is_system",   DataType::Boolean,  false),
    ])))
}

fn profile_schema() -> Arc<Schema> {
    // ADDED — not in the original file. "profile" wasn't a
    // recognized table name anywhere in schema_for/pzdb_upsert, so it
    // was silently falling through to files_schema() (22 columns,
    // built for file records) and producing a near-empty, wrong-shape
    // row. `id` is set equal to `did` on the Elixir side (one profile
    // row per user) so pzdb_upsert's delete-by-id upsert logic works.
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",         DataType::Utf8,  false),
        Field::new("did",        DataType::Utf8,  false),
        Field::new("gid",        DataType::Utf8,  false), // tenant_uuid
        Field::new("email",      DataType::Utf8,  true),
        Field::new("nickname",   DataType::Utf8,  true),
        Field::new("created_at", DataType::Int64, false),
        Field::new("updated_at", DataType::Int64, true),
    ])))
}

fn json_to_profile_batch(v: &Value) -> NifResult<RecordBatch> {
    let s  = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    let i64o = |k: &str| v.get(k).and_then(Value::as_i64);
    RecordBatch::try_new(
        profile_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("did")])),
            Arc::new(StringArray::from(vec![s("gid")])),
            Arc::new(StringArray::from(vec![so("email")])),
            Arc::new(StringArray::from(vec![so("nickname")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
            Arc::new(Int64Array::from(vec![i64o("updated_at")])),
        ],
    ).map_err(err)
}

fn space_meta_schema() -> Arc<Schema> {
    // ADDED — for SpaceProvisioner's empty-space marker rows
    // ("public"/"professional" at registration time, table "_meta").
    // Same unrecognized-table problem as profile above.
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",         DataType::Utf8,  false),
        Field::new("did",        DataType::Utf8,  false),
        Field::new("space",      DataType::Utf8,  false),
        Field::new("created_at", DataType::Int64, false),
    ])))
}

fn json_to_space_meta_batch(v: &Value) -> NifResult<RecordBatch> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        space_meta_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("did")])),
            Arc::new(StringArray::from(vec![s("space")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
        ],
    ).map_err(err)
}

// ADDED — przma-web's Notes screen writes to "notes" (title/updatedAt
// metadata) and "notes_body" (Yjs CRDT state) as two separate tables per
// note id (see NotesContainer.tsx / PzdbCollabEditor.tsx) — neither name
// was recognized anywhere in schema_for/pzdb_upsert before this, so both
// were silently falling through to files_schema() (22 file-specific
// columns) and would have produced wrong-shape, mostly-null rows.
fn notes_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",         DataType::Utf8,  false),
        Field::new("did",        DataType::Utf8,  false),
        Field::new("title",      DataType::Utf8,  false),
        Field::new("created_at", DataType::Int64, false),
        Field::new("updated_at", DataType::Int64, false),
    ])))
}

fn json_to_notes_batch(v: &Value) -> NifResult<RecordBatch> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        notes_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("did")])),
            Arc::new(StringArray::from(vec![s("title")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
            Arc::new(Int64Array::from(vec![i64v("updated_at")])),
        ],
    ).map_err(err)
}

// yjs_state is the base64-encoded Yjs document state (see
// client/src/lib/pzdb/yjs-codec.ts's encodeYDocState) — stored and
// returned as an opaque string, never interpreted server-side. plain_text
// is a denormalized, human-readable copy of the same content (from
// editor.getText() client-side) purely so this row is inspectable/
// searchable without decoding CRDT state.
fn notes_body_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",         DataType::Utf8,  false),
        Field::new("did",        DataType::Utf8,  false),
        Field::new("yjs_state",  DataType::Utf8,  false),
        Field::new("plain_text", DataType::Utf8,  false),
        Field::new("updated_at", DataType::Int64, false),
    ])))
}

fn json_to_notes_body_batch(v: &Value) -> NifResult<RecordBatch> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        notes_body_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("did")])),
            Arc::new(StringArray::from(vec![s("yjs_state")])),
            Arc::new(StringArray::from(vec![s("plain_text")])),
            Arc::new(Int64Array::from(vec![i64v("updated_at")])),
        ],
    ).map_err(err)
}

fn contact_suggestion_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",                    DataType::Utf8,  false),
        Field::new("owner_did",             DataType::Utf8,  false),
        Field::new("suggested_contact_ref", DataType::Utf8,  false),
        Field::new("entity_type",           DataType::Utf8,  false),
        Field::new("source",                DataType::Utf8,  false),
        Field::new("status",                DataType::Utf8,  false), // pending|approved|dismissed
        Field::new("created_at",            DataType::Int64, false),
    ])))
}

fn json_to_contact_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so   = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let b    = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        contact_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("owner_did")])),
            Arc::new(StringArray::from(vec![s("entity_type")])),
            Arc::new(StringArray::from(vec![s("contact_ref")])),
            Arc::new(StringArray::from(vec![s("contact_ref_type")])),
            Arc::new(StringArray::from(vec![so("contact_type_id")])),
            Arc::new(BooleanArray::from(vec![b("is_emergency_contact")])),
            Arc::new(StringArray::from(vec![so("company_name")])),
            Arc::new(StringArray::from(vec![s("source")])),
            Arc::new(StringArray::from(vec![s("status")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
            Arc::new(Int64Array::from(vec![i64v("updated_at")])),
        ],
    ).map_err(err)
}

fn json_to_contact_type_batch(v: &Value) -> NifResult<RecordBatch> {
    let s  = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let b  = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
    RecordBatch::try_new(
        contact_type_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![so("owner_did")])),
            Arc::new(StringArray::from(vec![s("name")])),
            Arc::new(StringArray::from(vec![so("description")])),
            Arc::new(BooleanArray::from(vec![b("is_system")])),
        ],
    ).map_err(err)
}

fn json_to_contact_suggestion_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        contact_suggestion_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("owner_did")])),
            Arc::new(StringArray::from(vec![s("suggested_contact_ref")])),
            Arc::new(StringArray::from(vec![s("entity_type")])),
            Arc::new(StringArray::from(vec![s("source")])),
            Arc::new(StringArray::from(vec![s("status")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
        ],
    ).map_err(err)
}

fn json_to_circle_invite_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        circle_invite_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("invite_code")])),
            Arc::new(StringArray::from(vec![s("circle_id")])),
            Arc::new(StringArray::from(vec![s("owner_did")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
        ],
    ).map_err(err)
}

fn json_to_cas_meta_batch(v: &Value) -> NifResult<RecordBatch> {
    let s    = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so   = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    RecordBatch::try_new(
        cas_meta_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("hash")])),
            Arc::new(StringArray::from(vec![s("cas_uri")])),
            Arc::new(StringArray::from(vec![so("uri")])),
            Arc::new(StringArray::from(vec![so("uri_type")])),
            Arc::new(StringArray::from(vec![so("s3_uri")])),
            Arc::new(StringArray::from(vec![s("space")])),
            Arc::new(StringArray::from(vec![s("did")])),
            Arc::new(Int64Array::from(vec![i64v("ref_count")])),
            Arc::new(Int64Array::from(vec![i64v("size_bytes")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
            Arc::new(Int64Array::from(vec![i64v("updated_at")])),
        ],
    )
    .map_err(err)
}

fn schema_for(table: &str) -> Arc<Schema> {
    match table {
        "outbox" | "inbox" => activity_schema(),
        "cas_meta" => cas_meta_schema(),
        "auth" => auth_schema(),
        "sessions" => sessions_schema(),
        "circles"            => circle_schema(),          // ← add
        "circle_members"     => circle_member_schema(),    // ← add
        "circle_invites"     => circle_invite_schema(),
        "circle_pins"        => circle_pin_schema(),
        "circle_followers"     => circle_follower_schema(),     // NEW
        "circle_public_index"  => circle_public_index_schema(), // NEW — see §4 of guide
        "person_follows"       => person_follow_schema(),       // NEW — person-to-person follow
        "contacts"              => contact_schema(),            // NEW
        "contact_types"         => contact_type_schema(),       // NEW
        "contact_suggestions"   => contact_suggestion_schema(), // NEW
        "profile"                => profile_schema(),           // ADDED — see profile_schema() above
        "_meta"                  => space_meta_schema(),        // ADDED — see space_meta_schema() above
        "notes"                  => notes_schema(),             // ADDED — see notes_schema() above
        "notes_body"             => notes_body_schema(),        // ADDED — see notes_body_schema() above
        _ => files_schema(),   // existing, untouched
    }
}

fn json_to_activity_batch(v: &Value) -> NifResult<RecordBatch> {
    let s  = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    let user_type = v.get("user_type")
        .and_then(Value::as_str)
        .filter(|s| *s == "person" || *s == "agent")
        .ok_or_else(|| err("user_type is required and must be \"person\" or \"agent\""))?
        .to_string();
    RecordBatch::try_new(
        activity_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("owner_did")])),
            Arc::new(StringArray::from(vec![s("actor")])),
            Arc::new(StringArray::from(vec![s("activity_type")])),
            Arc::new(StringArray::from(vec![s("space")])),
            Arc::new(StringArray::from(vec![so("object_id")])),
            Arc::new(StringArray::from(vec![so("object_cas")])),
            Arc::new(StringArray::from(vec![so("object_name")])),
            Arc::new(StringArray::from(vec![s("to_json")])),
            Arc::new(StringArray::from(vec![s("raw_json")])),
            Arc::new(StringArray::from(vec![s("status")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
            Arc::new(StringArray::from(vec![so("saved_file_id")])),
            Arc::new(StringArray::from(vec![user_type])),
        ],
    ).map_err(err)
}

async fn open_or_create(dir: &str, table: &str) -> NifResult<Table> {
    let conn = connect(dir).execute().await.map_err(err)?;
    match conn.open_table(table).execute().await {
        Ok(t) => Ok(t),
        Err(_) => conn
            .create_empty_table(table, schema_for(table))
            .execute()
            .await
            .map_err(err),
    }
}

// Build a single-row RecordBatch from the JSON the Elixir side sends.
// (PzDb.backfill guarantees all non-nullable fields are present.)
fn json_to_files_batch(v: &Value) -> NifResult<RecordBatch> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so = |k: &str| v.get(k).and_then(Value::as_str).map(|x| x.to_string());
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    let i32d = |k: &str, d: i32| v.get(k).and_then(Value::as_i64).map(|n| n as i32).unwrap_or(d);
    let i32o = |k: &str| v.get(k).and_then(Value::as_i64).map(|n| n as i32);
    let b = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);

    let mut emb: Vec<f32> = v
        .get("embedding")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|n| n.as_f64().unwrap_or(0.0) as f32).collect())
        .unwrap_or_default();
    emb.resize(EMBEDDING_DIM as usize, 0.0);
    let emb_array = FixedSizeListArray::try_new(
        Arc::new(Field::new("item", DataType::Float32, false)),
        EMBEDDING_DIM,
        Arc::new(Float32Array::from(emb)),
        None,
    )
    .map_err(err)?;

    RecordBatch::try_new(
        files_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("did")])),
            Arc::new(StringArray::from(vec![s("space")])),
            Arc::new(StringArray::from(vec![s("name")])),
            Arc::new(StringArray::from(vec![s("path")])),
            Arc::new(StringArray::from(vec![s("mime_type")])),
            Arc::new(Int64Array::from(vec![i64v("size_bytes")])),
            Arc::new(StringArray::from(vec![s("content_cas")])),
            Arc::new(StringArray::from(vec![so("thumbnail_cas")])),
            Arc::new(StringArray::from(vec![s("versions_json")])),
            Arc::new(Int32Array::from(vec![i32d("current_version", 1)])),
            Arc::new(StringArray::from(vec![s("tags_json")])),
            Arc::new(StringArray::from(vec![so("source_uri")])),
            Arc::new(emb_array),
            Arc::new(BooleanArray::from(vec![b("is_public")])),
            Arc::new(BooleanArray::from(vec![b("is_encrypted")])),
            Arc::new(StringArray::from(vec![s("upload_status")])),
            Arc::new(Int32Array::from(vec![i32o("chunk_count")])),
            Arc::new(Int32Array::from(vec![i32o("chunks_received")])),
            Arc::new(Int64Array::from(vec![i64v("created_at")])),
            Arc::new(Int64Array::from(vec![i64v("updated_at")])),
            Arc::new(BooleanArray::from(vec![b("synced")])),
        ],
    )
    .map_err(err)
}

fn batches_to_json(batches: &[RecordBatch]) -> Vec<Value> {
    let mut buf = Vec::new();
    {
        let mut writer = arrow_json::ArrayWriter::new(&mut buf);
        for batch in batches {
            let _ = writer.write(batch);
        }
        let _ = writer.finish();
    }
    serde_json::from_slice::<Vec<Value>>(&buf).unwrap_or_default()
}

// Escape single quotes for the SQL-ish filter LanceDB uses.
fn sql_quote(s: &str) -> String {
    s.replace('\'', "''")
}

// ADDED — the generic row shape przma-web's pzdb-sync-client.ts actually
// speaks (CouchDB-replication-protocol style: _revs_diff/_bulk_docs/
// _changes/GET :docid — verified field-for-field against that file and
// schema.ts, not guessed). This is DELIBERATELY separate from the
// domain-specific schemas above (files_schema, notes_schema, ...): every
// sync-protocol table is stored at "{table_path}_sync" (see
// sync_table_name below), never colliding with a domain table of the same
// conceptual name. "doc_id" is the actual document identity; "id" is the
// Lance row key "{doc_id}::{rev}" so every revision is its own row — same
// reasoning as notes_schema's id/doc_id split above.
fn pzdb_row_schema() -> Arc<Schema> {
    Arc::new(Schema::new(Fields::from(vec![
        Field::new("id",             DataType::Utf8,  false),
        Field::new("doc_id",         DataType::Utf8,  false),
        Field::new("rev",            DataType::Utf8,  false),
        Field::new("rev_generation", DataType::Int32, false),
        Field::new("parent_rev",     DataType::Utf8,  true),
        Field::new("is_deleted",     DataType::Boolean, false),
        Field::new("seq",            DataType::Int64, false),
        Field::new("doc_type",       DataType::Utf8,  true),
        Field::new("context_ref",    DataType::Utf8,  true),
        Field::new("body",           DataType::Utf8,  false),
    ])))
}

fn json_to_pzdb_row_batch(v: &Value) -> NifResult<RecordBatch> {
    let s  = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    let so = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let i32v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0) as i32;
    let i64v = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    let boolv = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
    RecordBatch::try_new(
        pzdb_row_schema(),
        vec![
            Arc::new(StringArray::from(vec![s("id")])),
            Arc::new(StringArray::from(vec![s("doc_id")])),
            Arc::new(StringArray::from(vec![s("rev")])),
            Arc::new(Int32Array::from(vec![i32v("rev_generation")])),
            Arc::new(StringArray::from(vec![so("parent_rev")])),
            Arc::new(BooleanArray::from(vec![boolv("is_deleted")])),
            Arc::new(Int64Array::from(vec![i64v("seq")])),
            Arc::new(StringArray::from(vec![so("doc_type")])),
            Arc::new(StringArray::from(vec![so("context_ref")])),
            Arc::new(StringArray::from(vec![s("body")])),
        ],
    ).map_err(err)
}

// Every sync-protocol table lives at a name distinct from its
// domain-specific counterpart — see pzdb_row_schema's comment above.
fn sync_table_name(table_path: &str) -> String {
    format!("{table_path}_sync")
}

async fn open_or_create_pzdb_row(base_path: &str, table_path: &str) -> NifResult<Table> {
    let conn = connect(base_path).execute().await.map_err(err)?;
    let name = sync_table_name(table_path);
    match conn.open_table(&name).execute().await {
        Ok(t) => Ok(t),
        Err(_) => conn
            .create_empty_table(&name, pzdb_row_schema())
            .execute()
            .await
            .map_err(err),
    }
}

// ── REAL NIFs ────────────────────────────────────────────────────────────────

/// Reserves `count` consecutive seq values for a "{table_path}" cursor.
/// LanceDB has no row-level autoincrement — this small counter table
/// (schema: id, next_seq) IS the monotonic sequence, coordinated through
/// Lance's own optimistic-concurrency commit (retry-on-conflict), living
/// in the same object storage as everything else. No Postgres, no
/// external database — matches the decentralized design explicitly, not
/// an oversight.
#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_reserve_seq(base_path: String, table_path: String, count: i64) -> NifResult<String> {
    rt().block_on(async move {
        const MAX_ATTEMPTS: u32 = 5;
        let counter_table_name = "_seq_counters";
        let schema: Arc<Schema> = Arc::new(Schema::new(Fields::from(vec![
            Field::new("id",       DataType::Utf8,  false),
            Field::new("next_seq", DataType::Int64, false),
        ])));

        for attempt in 1..=MAX_ATTEMPTS {
            let conn = connect(&base_path).execute().await.map_err(err)?;
            let table = match conn.open_table(counter_table_name).execute().await {
                Ok(t) => t,
                Err(_) => conn
                    .create_empty_table(counter_table_name, schema.clone())
                    .execute()
                    .await
                    .map_err(err)?,
            };

            let filter = format!("id = '{}'", sql_quote(&table_path));
            let batches: Vec<RecordBatch> = table
                .query()
                .only_if(filter)
                .limit(1)
                .execute()
                .await
                .map_err(err)?
                .try_collect()
                .await
                .map_err(err)?;

            let current: i64 = match batches.first() {
                Some(b) if b.num_rows() > 0 => {
                    let col = b.column_by_name("next_seq").ok_or_else(|| err("missing next_seq"))?;
                    let arr = col
                        .as_any()
                        .downcast_ref::<Int64Array>()
                        .ok_or_else(|| err("bad next_seq type"))?;
                    arr.value(0)
                }
                _ => 1,
            };

            let first_seq = current;
            let new_next = first_seq + count;
            let batch = RecordBatch::try_new(
                schema.clone(),
                vec![
                    Arc::new(StringArray::from(vec![table_path.clone()])),
                    Arc::new(Int64Array::from(vec![new_next])),
                ],
            ).map_err(err)?;
            let reader = RecordBatchIterator::new(vec![Ok(batch)], schema.clone());

            let mut merge_insert = table.merge_insert(&["id"]);
            let merge_insert = merge_insert
                .when_matched_update_all(None)
                .when_not_matched_insert_all()
                .clone();
            let commit = merge_insert.execute(Box::new(reader)).await;

            match commit {
                Ok(_) => return Ok(json!({"first_seq": first_seq}).to_string()),
                Err(_) if attempt < MAX_ATTEMPTS => {
                    tokio::time::sleep(std::time::Duration::from_millis(50 * attempt as u64)).await;
                    continue;
                }
                Err(e) => return Err(err(e)),
            }
        }
        unreachable!("every branch above returns before the for loop can end normally")
    })
}

/// revs_diff: { doc_id => [rev, ...] } -> { doc_id => { "missing": [rev, ...] } }
#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_revs_diff(base_path: String, table_path: String, requested_json: String) -> NifResult<String> {
    rt().block_on(async move {
        let requested: Value = serde_json::from_str(&requested_json).map_err(err)?;
        let requested = requested.as_object().ok_or_else(|| err("expected a JSON object"))?;

        let table = open_or_create_pzdb_row(&base_path, &table_path).await?;
        let mut response = serde_json::Map::new();

        for (doc_id, revs) in requested {
            let requested_revs: Vec<String> = revs
                .as_array()
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();

            let filter = format!("doc_id = '{}'", sql_quote(doc_id));
            let batches: Vec<RecordBatch> = table
                .query()
                .only_if(filter)
                .limit(10_000)
                .execute()
                .await
                .map_err(err)?
                .try_collect()
                .await
                .map_err(err)?;

            let existing: std::collections::HashSet<String> = batches
                .iter()
                .flat_map(|b| {
                    let col = b.column_by_name("rev");
                    let arr = col.and_then(|c| c.as_any().downcast_ref::<StringArray>());
                    (0..b.num_rows())
                        .map(|i| arr.map(|a| a.value(i).to_string()).unwrap_or_default())
                        .collect::<Vec<_>>()
                })
                .collect();

            let missing: Vec<Value> = requested_revs
                .into_iter()
                .filter(|r| !existing.contains(r))
                .map(Value::String)
                .collect();

            response.insert(doc_id.clone(), json!({ "missing": missing }));
        }

        Ok(Value::Object(response).to_string())
    })
}

/// bulk_insert: docs already carry their own seq (assigned by the Elixir
/// controller via pzdb_reserve_seq before calling this) — same division of
/// responsibility the original design called for, just backed by
/// pzdb_reserve_seq instead of Postgres.
#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_bulk_insert(base_path: String, table_path: String, docs_json: String) -> NifResult<String> {
    rt().block_on(async move {
        let docs: Vec<Value> = serde_json::from_str(&docs_json).map_err(err)?;
        let table = open_or_create_pzdb_row(&base_path, &table_path).await?;

        let mut count = 0;
        for doc in &docs {
            let batch = json_to_pzdb_row_batch(doc)?;
            let reader = RecordBatchIterator::new(vec![Ok(batch)], pzdb_row_schema());
            table.add(reader).execute().await.map_err(err)?;
            count += 1;
        }

        Ok(json!({"status": "ok", "count": count}).to_string())
    })
}

/// changes_since: rows with seq > since, one entry per doc_id (its
/// highest-seq revision), ascending.
#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_changes_since(base_path: String, table_path: String, since: i64) -> NifResult<String> {
    rt().block_on(async move {
        let table = open_or_create_pzdb_row(&base_path, &table_path).await?;
        let filter = format!("seq > {since}");
        let batches: Vec<RecordBatch> = table
            .query()
            .only_if(filter)
            .limit(10_000)
            .execute()
            .await
            .map_err(err)?
            .try_collect()
            .await
            .map_err(err)?;

        let rows = batches_to_json(&batches);

        let mut latest_per_doc: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
        for row in rows {
            let doc_id = row.get("doc_id").and_then(Value::as_str).unwrap_or("").to_string();
            let seq = row.get("seq").and_then(Value::as_i64).unwrap_or(0);
            let replace = latest_per_doc
                .get(&doc_id)
                .and_then(|existing| existing.get("seq"))
                .and_then(Value::as_i64)
                .map(|existing_seq| seq > existing_seq)
                .unwrap_or(true);
            if replace {
                latest_per_doc.insert(doc_id, row);
            }
        }

        let mut results: Vec<Value> = latest_per_doc.into_values().collect();
        results.sort_by_key(|r| r.get("seq").and_then(Value::as_i64).unwrap_or(0));

        let last_seq = results.last().and_then(|r| r.get("seq")).and_then(Value::as_i64).unwrap_or(since);

        let results: Vec<Value> = results
            .into_iter()
            .map(|r| {
                json!({
                    "seq": r.get("seq"),
                    "id": r.get("doc_id"),
                    "changes": [{"rev": r.get("rev")}],
                    "deleted": r.get("is_deleted").and_then(Value::as_bool).unwrap_or(false),
                })
            })
            .collect();

        Ok(json!({"results": results, "last_seq": last_seq}).to_string())
    })
}

/// get_doc: ALL revisions for doc_id (controller picks the target rev and
/// walks the parent_rev chain in Elixir — one Lance query, not one round
/// trip per ancestor, same reasoning the original design called for).
#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_get_doc(base_path: String, table_path: String, docid: String) -> NifResult<String> {
    rt().block_on(async move {
        let table = open_or_create_pzdb_row(&base_path, &table_path).await?;
        let filter = format!("doc_id = '{}'", sql_quote(&docid));
        let batches: Vec<RecordBatch> = table
            .query()
            .only_if(filter)
            .limit(10_000)
            .execute()
            .await
            .map_err(err)?
            .try_collect()
            .await
            .map_err(err)?;

        Ok(json!({"revisions": batches_to_json(&batches)}).to_string())
    })
}



#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_provision_table(
    base_path: String,
    table_path: String,
    _schema_name: String,
) -> NifResult<String> {
    rt().block_on(async move {
        let _ = open_or_create(&base_path, &table_path).await?;
        Ok(json!({"status": "ok", "table": table_path}).to_string())
    })
}

#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_upsert(
    base_path: String,
    table_path: String,
    record_json: String,
    _merge_keys: String, // caller passes "id" (a plain string, not a list)
) -> NifResult<String> {
    rt().block_on(async move {
        let v: Value = serde_json::from_str(&record_json).map_err(err)?;
        let table = open_or_create(&base_path, &table_path).await?;

        let id = v.get("id").and_then(Value::as_str).unwrap_or("");
        // idempotent upsert: remove any existing row with this id, then add
        let _ = table.delete(&format!("id = '{}'", sql_quote(id))).await;

        let batch = match table_path.as_str() {
            "outbox" | "inbox" => json_to_activity_batch(&v)?,
            "cas_meta"         => json_to_cas_meta_batch(&v)?,
            "auth"             => json_to_auth_batch(&v)?,
            "sessions"         => json_to_sessions_batch(&v)?,
            "circles"          => json_to_circle_batch(&v)?,          // ← add
            "circle_members"   => json_to_circle_member_batch(&v)?,   // ← add
            "circle_invites"   => json_to_circle_invite_batch(&v)?,
            "circle_pins" => json_to_circle_pin_batch(&v)?,
            "circle_followers"      => json_to_circle_follower_batch(&v)?,       // NEW
            "circle_public_index"   => json_to_circle_public_index_batch(&v)?,   // NEW
            "person_follows"        => json_to_person_follow_batch(&v)?,         // NEW
            "contacts"               => json_to_contact_batch(&v)?,             // NEW
            "contact_types"          => json_to_contact_type_batch(&v)?,        // NEW
            "contact_suggestions"    => json_to_contact_suggestion_batch(&v)?,   // NEW
            "profile"                 => json_to_profile_batch(&v)?,            // ADDED
            "_meta"                   => json_to_space_meta_batch(&v)?,         // ADDED
            "notes"                   => json_to_notes_batch(&v)?,              // ADDED
            "notes_body"              => json_to_notes_body_batch(&v)?,         // ADDED
            _                  => json_to_files_batch(&v)?,

        };
        let reader = RecordBatchIterator::new(vec![Ok(batch)], schema_for(&table_path));
        table.add(reader).execute().await.map_err(err)?;

        Ok(json!({"status": "ok", "id": id, "version": now_micros()}).to_string())
    })
}

#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_read_many(
    base_path: String,
    table_path: String,
    filter: String,
    limit: u64,
    _offset: u64,
) -> NifResult<String> {
    rt().block_on(async move {
        let conn = connect(&base_path).execute().await.map_err(err)?;
        // Missing table => empty result (not an error).
        let table = match conn.open_table(&table_path).execute().await {
            Ok(t) => t,
            Err(_) => return Ok(json!({"status": "ok", "records": [], "total": 0}).to_string()),
        };

        let mut q = table.query().limit(limit as usize);
        if !filter.trim().is_empty() {
            q = q.only_if(filter);
        }
        let batches: Vec<RecordBatch> =
            q.execute().await.map_err(err)?.try_collect().await.map_err(err)?;

        let records = batches_to_json(&batches);
        let total = records.len();
        Ok(json!({"status": "ok", "records": records, "total": total}).to_string())
    })
}

// ── STUBS (present only to satisfy the nif.ex contract; not on the upload path) ─

#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_batch_upsert(
    _base_path: String,
    _table_path: String,
    records_json: String,
    _merge_keys: String,
) -> NifResult<String> {
    let records: Vec<Value> = serde_json::from_str(&records_json).map_err(err)?;
    Ok(json!({"status": "ok", "count": records.len()}).to_string())
}

#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_read(_base_path: String, _table_path: String, _record_id: String) -> NifResult<String> {
    Ok(json!({"status": "ok", "record": null}).to_string())
}

#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_soft_delete(
    _base_path: String,
    _table_path: String,
    _record_id: String,
    _deleted_by: String,
) -> NifResult<String> {
    Ok(json!({"status": "ok"}).to_string())
}

#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_version(_base_path: String, _table_path: String) -> NifResult<String> {
    Ok(json!({"status": "ok", "version": 1}).to_string())
}

#[rustler::nif(schedule = "DirtyIo")]
fn pzdb_cache_invalidate(_base_path: String, _table_path: String) -> NifResult<String> {
    Ok(json!({"status": "ok"}).to_string())
}

rustler::init!("Elixir.PRZMA.PzDb.NIF");