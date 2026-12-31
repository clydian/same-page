import { Play } from 'lucide-react';

export function ScorePlaybackIcon({ playable, offline }: { playable?: boolean; offline: boolean }) {
  if (playable === false) return <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 5a1.5 1.5 0 0 1 2.25-1.3l11 6.4a1.5 1.5 0 0 1 0 2.6l-11 6.4A1.5 1.5 0 0 1 4 17.8Z" />
    <path d="M18.5 22v-6m-3 3 3-3 3 3" />
  </svg>;
  return <Play size={20} strokeWidth={2.4} aria-hidden="true"
    strokeDasharray={offline ? undefined : '5.62 3.44'} strokeDashoffset={offline ? undefined : 1.63} />;
}
