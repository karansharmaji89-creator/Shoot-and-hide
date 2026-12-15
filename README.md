# Shoot and Hide

Multiplayer hide-and-shoot. Up to 10 players per room, split into two teams.
Each round one player hides and every player on the other team gets a turn to shoot
(3 bullets each, more with upgrades). Hits score points for the shooting team.
First team to 5 round wins takes the match. Winners earn coins to spend in the shop.

## Run locally
    npm install
    npm start            # open http://localhost:3000 in two or more browser windows

## Deploy (Netlify for the website, Render for the game server)
Netlify hosts static files only and cannot keep the live WebSocket connections the game
needs, so the game server runs on a Node host (Render, Railway or Fly.io).

1. Deploy the server (Render): New > Web Service, connect this repo.
   Build command: `npm install`   Start command: `npm start`
   Environment variable: `CLIENT_ORIGIN` = your Netlify URL (e.g. https://shoot-and-hide.netlify.app)
   Note the URL it gives you, e.g. https://shoot-and-hide.onrender.com
2. Point the client at the server: edit `client/config.js`:
       window.SERVER_URL = 'https://shoot-and-hide.onrender.com';
3. Deploy the client (Netlify): drag the `client` folder into app.netlify.com/drop,
   or connect the repo with base directory `client`.
4. Share the Netlify link. Friends enter a name and room code to join.

## Rules (tune in server/index.js > CFG)
- Hider has 8 seconds to hide, then shooters take turns.
- Each shooter has 3 bullets (Extra bullet upgrade adds 1, max 3 levels).
- Crates and drums break on a hit; walls block bullets.
- Round goes to the shooting team on a hit, otherwise to the hiding team.
- Winners get 100 coins each, losers 20, the shooter who hits gets 25 bonus.

## Known limits (prototype)
- Accounts and coins are kept in memory and reset when the server restarts. Use a database next.
- Players are identified by nickname, so two people with the same name share coins.
- Mobile play: pointer/touch drag works, but there are no on-screen controls yet.
