export function rankScores<T extends { score: number }>(rows: T[]) {
  let place = 0;
  return rows.map((row, index) => {
    const previousTied = rows[index - 1]?.score === row.score;
    if (!previousTied) place = index + 1;
    return { row, place, tied: previousTied || rows[index + 1]?.score === row.score };
  });
}

export function estimatePracticeRank(rows: { score: number; own: boolean }[], score: number) {
  // The board shows one best per member in this filter. A tie with the
  // member's own best leaves that saved entry in place.
  if (rows.some(row => row.own && row.score >= score)) return { kind: 'kept' } as const;
  const others = rows.filter(row => !row.own);
  return { kind: 'estimate', place: 1 + others.filter(row => row.score > score).length,
    tied: others.some(row => row.score === score) } as const;
}
