// The kinds of score a game can have. Each game in games.js names one.
//
//   best     what a player's best score is called
//   lowest   a smaller number is better
//   show     the score on a leaderboard
//   full     the score where nothing around it says what it is

const number = (n) => n.toLocaleString('en');

/** 83456 ms is 1:23.45. It rounds down, the same as the clock in the game. */
function time(ms) {
  const hundredths = Math.floor(ms / 10);
  const two = (n) => String(n).padStart(2, '0');
  return `${Math.floor(hundredths / 6000)}:${two(Math.floor(hundredths / 100) % 60)}.${two(hundredths % 100)}`;
}

export const kinds = {
  points: { best: 'Best game', show: number, full: (n) => `${number(n)} point${n === 1 ? '' : 's'}` },
  time: { best: 'Fastest solve', lowest: true, show: time, full: time },
  obstacles: { best: 'Most obstacles', show: number, full: (n) => `${number(n)} cleared` },
};
