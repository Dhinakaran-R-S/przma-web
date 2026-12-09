'use client';

import HomeScreen from '@/components/app-shell/HomeScreen';
import TodayHub from '@/components/home/TodayHub';

export default function OliRoute() {
  return (
    <>
      <TodayHub />
      <HomeScreen />
    </>
  );
}
