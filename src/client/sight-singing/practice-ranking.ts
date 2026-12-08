export function rankScores<T extends { score: number }>(rows: T[]) {
  let place = 0;
  return rows.map((row, index) => {
    const previousTied = rows[index - 1]?.score === row.score;
    if (!previousTied) place = index + 1;
    return { row, place, tied: previousTied || rows[index + 1]?.score === row.score };
  });
}
