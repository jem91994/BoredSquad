// Every game on the site. Add one here and it gets a tile on the home page
// and its own address at /play/<id>.
//
//   id       used in the address, so lowercase letters, numbers and dashes only
//   art      a picture in public/images, about 3:2
//   address  where the game itself runs. On your own computer that's localhost.
//            Once it's online, set the environment variable to its https address.
//   savesScores  the game sends its scores back here for the leaderboard (see the README)

export const games = [
  {
    id: 'contact',
    name: 'Contact',
    blurb: 'One of you has a secret word. The rest of you have to think alike to get it.',
    players: '3 to 16 players',
    art: '/images/contact.svg',
    address: process.env.CONTACT_URL || 'http://localhost:3000',
    savesScores: true,
  },
  {
    id: 'ugly-duckling',
    name: 'Ugly Duckling',
    blurb: 'Everyone knows the secret thing except one of you. Give hints, act natural, and find the odd duck out.',
    players: '3 to 16 players',
    art: '/images/ugly-duckling.svg',
    address: process.env.UGLY_DUCKLING_URL || 'http://localhost:3100',
    savesScores: true,
  },
];
