import { Play } from 'lucide-react';

export function ScorePlaybackIcon({ playable, offline }: { playable?: boolean; offline: boolean }) {
  if (playable === false) return <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M11.2 17.8 6.8 20.4A1.85 1.85 0 0 1 4 18.8V5.2A1.85 1.85 0 0 1 6.8 3.6L19 10.7Q19.8 11.2 19.8 12 M18 14.5V22M14.25 18.25H21.75" />
  </svg>;
  return <Play size={20} strokeWidth={2.4} aria-hidden="true"
    strokeDasharray={offline ? undefined : '5.62 3.44'} strokeDashoffset={offline ? undefined : 1.63} />;
}
