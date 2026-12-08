export function rankScores<T extends { score: number }>(rows: T[]) {
  let place = 0;
  return rows.map((row, index) => {
    const previousTied = rows[index - 1]?.score === row.score;
    if (!previousTied) place = index + 1;
    return { row, place, tied: previousTied || rows[index + 1]?.score === row.score };
  });
}

export type PracticeStanding = {
  voice: string;
  place: number;
  tied: boolean;
  personalBest: boolean;
  neighbors: ReturnType<typeof rankScores<RankedPracticeResult>>;
};

type RankedPracticeResult = { id: string; displayName: string; score: number; own: boolean };

export function practiceStanding(rows: RankedPracticeResult[], attempt: { id: string; voiceName: string }): PracticeStanding | undefined {
  const own = rows.findIndex(row => row.own);
  if (own < 0) return;
  const ranked = rankScores(rows);
  const { place, tied, row } = ranked[own];
  return {
    voice: attempt.voiceName, place, tied, personalBest: row.id !== attempt.id,
    neighbors: ranked.slice(Math.max(0, own - 2), own + 3),
  };
}
