import { redirect } from 'next/navigation';

// Contacts live inside Chats now; this keeps old links and bookmarks working.
export default function PeopleRoute() {
  redirect('/chat?view=contacts');
}
