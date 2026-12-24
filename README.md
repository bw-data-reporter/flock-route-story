# How many Flock cameras are on your drive? — scroll-driven route story

A static, no-build scrollytelling page (Leaflet + plain JavaScript) in Detroit News maroon/grey/white with the logo
bottom-right and Source Sans Pro (self-hosted in `fonts/`). Three hypothetical trips are drawn as the reader scrolls and
a counter tallies the known Flock cameras the route passes.

Trips: **Sterling Heights → downtown Detroit**, **Novi → St. Clair Shores**, **Detroit → Traverse City**.

## IMPORTANT: build the real routes first
The zip ships with **placeholder (draft) route lines** because the environment that built it couldn't reach a routing
service. A yellow DRAFT banner shows on the page and **the numbers are meaningless until you do this**:

    pip install pandas numpy          # once
    python scripts/build_routes.py    # needs internet; takes ~10 seconds

That requests the three driving routes from the public OSRM demo server (three requests; fine for a one-off build, not for
a busy live site), matches every camera in `data/cameras_with_agencies_mi.csv` to each route, and rewrites
`data/routes.js`. The draft banner disappears automatically. The page itself makes **no** routing or geocoding calls,
so readers' browsers send nothing to a routing service.

Options: `--base-url http://localhost:5000` to use your own OSRM server; `--draft` to regenerate the offline placeholder.

## Check the numbers before publishing
- `verification/<route>_cameras.csv` lists every camera within 100 m of each route, in driving order, with its distance
  from the route, position (mile) and an empty `analyst_check` column. Spot-check hits in street-level imagery: cross
  streets, parallel roads, and the far side of a divided highway are the likely false positives.
- **Check the start/end coordinates** in `ROUTES` at the top of `scripts/build_routes.py` (approximate civic landmarks).
  Edit them (and the names) and re-run if you want different endpoints.
- Method: a camera counts as "passed" if it's within **50 m** of the route (headline). 25 m and 100 m are shown as a
  range (`BUFFERS`/`HEADLINE` in the script). Records are counted individually; records at an identical location are not merged.
- Counts are a floor: only cameras in the dataset can be counted, and the data has no camera direction.

## Test in VS Code
Open the folder, right-click `index.html` → **Open with Live Server** (or run `python -m http.server 8000` and visit
http://localhost:8000). Opening the file directly also works.

## Edit the copy
Top of `js/story.js`: `COPY` (kicker, title, intro and a reporting placeholder per route) and `EXPLORER_URL` (link to your
explorer map; blank hides it). Anything in [square brackets] shows on the page in a yellow box so it can't be missed.
Static text (hero, method, closing) is in `index.html`. All numbers are calculated from `data/routes.js`, so copy can't
drift from the data.

## Deploy to GitHub Pages
Push the folder contents to the repo root, then Settings → Pages → Deploy from branch → `main` / root. All paths are
relative. `.nojekyll` is included and `verification/` is git-ignored. Embed in WordPress with an iframe.

## Notes
- **Basemap:** Esri Light Gray (no API key). Check Esri's terms for your traffic level; attribution is shown on the map.
- **Fonts:** Source Sans Pro (SIL Open Font License, copy in `fonts/`). Colors are CSS variables at the top of `css/story.css`.
- **Mobile:** cards sit at the bottom half of the screen; the map is non-interactive so scrolling never gets trapped.
- Libraries bundled in `vendor/`: Leaflet 1.9.4.
