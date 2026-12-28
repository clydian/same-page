import { Play } from 'lucide-react';

export function ScorePlaybackIcon({ playable }: { playable: boolean }) {
  // Six dashes around the rounded triangle, with the gaps clear of its corners.
  return <Play size={20} strokeWidth={2.4} aria-hidden="true"
    strokeDasharray={playable ? undefined : '5.62 3.44'} strokeDashoffset={playable ? undefined : 1.63} />;
}
