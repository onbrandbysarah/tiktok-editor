# TikTok editor by On Brand by Sarah

Private client tool. © 2026 On Brand by Sarah. All rights reserved.
This is not open source: see LICENSE. Viewing this page does not give you any rights to use it.

## Phone editor (test version)

`phone/` is a version that runs entirely in the browser on a client's phone: pick a video, it cuts the pauses, ums and repeated takes, then saves the finished video. No Claude, Google Drive or uploads. It's a plain web page (no build step): serve the folder over https. Needs iOS 16.4+ or a current Chrome. Tests: `node --test phone/test/cuts.test.mjs`.

Clients open it on an FG Funnels page (`phone/fg-page-code.txt` is the code on that page). The page loads the version named in `phone/release.txt` on main. To release: merge the change, then put that commit's full id in `phone/release.txt`.
