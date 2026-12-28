import { Play, PlayOff } from 'lucide-react';

export function ScorePlaybackIcon({ playable }: { playable: boolean }) {
  const Icon = playable ? Play : PlayOff;
  return <Icon size={18} aria-hidden="true" />;
}
