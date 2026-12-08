export function rankScores<T extends { score: number }>(rows: T[]) {
  let place = 0;
  return rows.map((row, index) => {
    const previousTied = rows[index - 1]?.score === row.score;
    if (!previousTied) place = index + 1;
    return { row, place, tied: previousTied || rows[index + 1]?.score === row.score };
  });
}

export function nearbyPracticeRanks<T extends { score: number; own: boolean }>(rows: T[], attempt?: T) {
  const own = rows.find(row => row.own);
  // Keep the saved personal best on ties. A new best follows existing scores
  // of equal value, matching the server's achievement order.
  const projected = attempt && (!own || attempt.score > own.score)
    ? [...rows.filter(row => !row.own), attempt].sort((a, b) => b.score - a.score) : rows;
  const ranked = rankScores(projected);
  const index = ranked.findIndex(({ row }) => row.own);
  return index === -1 ? [] : ranked.slice(Math.max(0, index - 2), index + 3);
}
