# BoredSquad

A website of party games to play with friends, on a computer or a phone. The site lists the games and sends people to them, and keeps accounts and leaderboards for anyone who wants one. Nobody has to log in to play.

## Run it on your computer

You need [Node.js](https://nodejs.org) 18 or newer. The site itself has nothing to install. On Windows, use Command Prompt.

Each of these needs its own Command Prompt, left running:

| Folder | Run | Address |
| --- | --- | --- |
| `BoredSquad` | `npm start` | `http://localhost:8080` |
| `contact-game` | `npm install` the first time, then `npm start` | `http://localhost:3000` |
| `ugly-duckling` | `npm install` the first time, then `npm start` | `http://localhost:3100` |

Open `http://localhost:8080`. The terminal also shows the address for phones on the same Wi-Fi. If a game says it picked a different port, close whatever is using its usual one and start it again.

## Accounts and scores

Everything is kept in the `data` folder, which the site makes the first time it runs:

- `boredsquad.json` holds accounts and scores. Copy it to back them up. Stop the site before changing or replacing it.
- `game-key.txt` proves that scores come from your games. Keep it private.

Passwords are stored scrambled with scrypt, so they can't be read back. There's no "forgot password" yet, because that needs a way to send email.

The leaderboards add up points from every finished game. A win is first place with at least one point, and guests count when places are worked out.

## Add a game

1. Put a picture for its tile in `public/images`, about 600 × 400.
2. Add the game to the list in `games.js`, with its own port, such as `http://localhost:3200`.
3. Restart the site.

Each game stays its own app in its own folder. The site only needs to know where it's running.

### Saving a game's scores

`contact-game` and `ugly-duckling` both do this, so copy from either:

1. `server/results.js` sends the final scores to the site, and `public/account.js` remembers who the player is. Change the game's id at the top of both.
2. In `server/index.js`, keep the `pass` that comes with `create` and `join`, send the site's address in `hello`, and call `sendResults` when the game ends.
3. In `public/screens.js`, send `account()?.pass` when someone creates or joins a game.
4. Add `savesScores: true` to the game in `games.js`.

## Change things

| What | Where |
| --- | --- |
| The list of games | `games.js` |
| Words on the home page | `views/home.html` |
| The bar at the top and the footer | `views/layout.html` |
| Words on the other pages | `pages.js` |
| Colours and fonts | The top of `public/style.css` |
| Logo and icons | `public/icons` |

`npm run dev` restarts the server whenever you change a `.js` file. Other changes only need a page reload. `npm test` runs the tests.

## How it fits together

- `server.js` answers every request and holds the rules for forms.
- `accounts.js` does passwords, logins and the passes that tell a game who's playing.
- `store.js` is the only file that knows how things are stored. To use a hosted database, write another class with the same methods and open it in `server.js`.
- `pages.js` builds the pages.

## Putting it online, later

The site and each game run as separate services. Before you do:

- Move `store.js` to a hosted database, or give the site a disk that survives restarts and set `DATA_DIR` to a folder on it. Many hosts wipe files on every deploy.
- Set these:

| Variable | On | To |
| --- | --- | --- |
| `BOREDSQUAD_KEY` | The site and every game | The same long random text |
| `BOREDSQUAD_URL` | Every game that saves scores | The site's https address |
| `CONTACT_URL`, `UGLY_DUCKLING_URL` | The site | Each game's https address |

- The limit on new accounts is per address, and most hosts make everyone look like one address. Change `newAccounts` in `server.js` to use the address your host passes along.

## Credits

The fonts are Funnel Display and Instrument Sans. Their licences are in the `licenses` folder.
