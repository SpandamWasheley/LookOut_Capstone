# Promo staging (advertisement footage)

For filming the advertisement, the web dashboard was dressed up with placeholders: the Overview
looked like a busy barangay with many cameras, alerts were pinned to look urgent, and a video
played on the camera tile. **All of it has been removed from the code.** This file records how
it was done so it can be put back in minutes.

## Bring it all back (one command)

The removal is a single commit that contains nothing else, so reverting it restores the
placeholders exactly:

```
git revert 4aaa792          # "Remove promo staging"
```

If that ever conflicts, the full pre-removal state is also tagged:

```
git show promo-staging-2026-12-21:lookout/src/CameraGrid.jsx > lookout/src/CameraGrid.jsx
# same for AlertFeed.jsx, admin_dashboard.jsx, EdgeEditorModal.jsx, api.js, SystemConfig.jsx,
# lookout_backend/core/serializers.py, lookout_backend/core/urls.py, lookout_backend/core/promo_fire.py
```

Then restart the dashboard. The code half is done; the data half is below (the demo rows and the
video file live in the local database / disk, not in git).

## What was placeholder, and where

| What you see | Where it lives | How it works |
|---|---|---|
| Alerts staying red "7 Days" / "2 Days", others NEW, others plain white | `lookout/src/AlertFeed.jsx` | `PROMO_STATE` maps an alert code to `"new"`, `"danger"` or `"plain"`. `isNewAlert` returns true only for `"new"` codes, `isUnattended` only for `"danger"` codes, so nothing changes with the clock. `PROMO_BADGE` supplies the badge text; `UnattendedBadge` took a `code` prop and used `PROMO_BADGE[code] ?? formatElapsed(...)`. `isNewAlert` also treated every active alert numbered ALT-1301 and up as NEW. The orange "Needs Reassign" cards need no code: they are alerts with `needs_reassignment` set. |
| 15 extra camera tiles (CAM-TTN-02..16), real camera shown as CAM-TTN-01 | `lookout/src/CameraGrid.jsx` | `PROMO_TILES` are front-end-only look-alikes (not in the database); `withPromoTiles(slots)` fills empty wall slots with them; `promoCode()` relabels CAM-SMOKE-01 as CAM-TTN-01 (display only). `cam.promo` tiles could not be expanded. |
| A video playing on the camera tile | `CameraGrid.jsx` (`PROMO_VIDEO`, `PromoVideo`, `promoClockStart`), `lookout/public/promo/cam-ttn-01.mp4`, `lookout/src/api.js` | The real camera's tile plays the file on a loop, muted. It follows one wall clock kept in `sessionStorage` key `lookout:promo-clock`, so leaving the page and coming back resumes mid-play; `clearAuth()` in `api.js` deletes the key so signing out restarts it. The Expand view plays it too. |
| Edge Zones drawn over a frame of that video | `lookout/src/EdgeEditorModal.jsx` | `promoVideoSrc` prop: the editor grabbed a still from the clip as its drawing frame. **Careful:** saving a zone there writes a real zone onto CAM-SMOKE-01 and restarts that detector. |
| No LIVE / REC / "online" badges | `CameraGrid.jsx` (`quiet` prop on `CameraTile`), `lookout/src/admin_dashboard.jsx` | `quiet` hid the LIVE and online badges on the Overview tile and the wall. The Overview "REC" indicator (red pulsing dot + REC) was removed. |
| Feeds wall opening at 2x2 and remembering the choice | `CameraGrid.jsx` | Module variable `rememberedLayout` (started at `"2x2"`, earlier `"4x4"`). The real default is 1x1 and is not remembered (see CLAUDE.md). |
| Settings opening on My Account | `lookout/src/SystemConfig.jsx` | `useState("account")` instead of `isAdmin ? "parking" : "account"`. |
| "Hikvision DS-2CD1047G2" on uploaded-footage alerts | `lookout_backend/core/serializers.py` `AlertSerializer.get_camera_zone` | Returned that string for `-TEST` cameras instead of "Uploaded footage". `core/tests_alert_workflow.py` asserts the real string, so the test fails while this is on. |
| F8 files one new alert on cue | `lookout_backend/core/promo_fire.py`, route `promo/fire/` in `core/urls.py`, key handler in `admin_dashboard.jsx` | Admin-only `POST /api/promo/fire/` clones alert ALT-1258 (a drinking alert whose clip is the one on the tile), re-dated to today at its original 6:31 PM Manila time, set active / Possible. It reuses the source's evidence files; nothing is detected. Each press makes a real row. |

Kept on purpose (not placeholders): skeleton screens, the Personnel toolbar, the 5-card KPI row
with "Needs Reassign", the Needs Reassign card layout, new alerts sorting to the top of the
Overview, the Overview tile filling its panel.

## The data half (local database and disk, never in git)

Re-create these after restoring the code. The database is `lookout_backend/db.sqlite3` (git-ignored).

- **Demo alerts.** ALT-1292..1299 were made by cloning real alerts (reusing their evidence files)
  and setting level / peak_level to `warning` ("Possible"), except ALT-1299, a real
  `manage.py watch_merged --only thief` run on a holdup test clip. ALT-1295 and ALT-1296 had
  `needs_reassignment=True` (orange). ALT-1293 was back-dated 2 days and ALT-1294 7 days (the red
  "N Days" cards). ALT-1292 / 1297 / 1298 / 1299 were minutes old. ALT-1300 is a smoking clone.
  Alerts ALT-1301 and up were made by F8. On 2026-12-21 some of these were later deleted or
  dismissed, so check what still exists before re-cloning.
- **Queue clean-up for the shot.** ALT-1274, 1275 and 1276 (old active alerts) were set to
  `acknowledged` so "7 Days" cards left the queue; 1274 had also been `needs_reassignment`.
- **Camera address.** The 12 `-TEST` cameras had `address=''`; they were set to "Natividad Street"
  so the card shows a location.
- **Demo accounts.** Ten users (role `both` x5 and `officer` x5) with Officer rows, badges B-601..605
  and B-701..705, fictional names (rafael.delacruz, maria.santos, jose.ramirez, angelica.reyes,
  carlo.mendoza, juan.bautista, liza.villanueva, mark.castillo, rhea.navarro, paolo.aquino), fake
  phone numbers, `sms_alerts` off, and the demo password (not recorded here). Their `Officer.location`
  was blank so nothing shows in Assign Officers. Delete them when the staging is torn down.
- **The video.** `lookout/public/promo/cam-ttn-01.mp4` is 1280x720, H.264, about 5:50, looped, and is
  git-ignored (`*.mp4`) because it is 60+ MB. It was converted from the drinking test clip
  `Drinknightfar.mkv` roughly as:
  `ffmpeg -i Drinknightfar.mkv -vf scale=1280:720 -c:v libx264 -crf 23 -an -movflags +faststart cam-ttn-01.mp4`.
  The file is still on disk. If it is missing, the tile simply shows the normal feed.

## Tearing it down again

`git revert` the revert, or delete the pieces in the table above; then remove the demo alerts
(ALT-1292..1300 and anything F8 made), restore ALT-1274..1276 to `active`, clear the demo accounts,
and empty the `-TEST` cameras' address.
