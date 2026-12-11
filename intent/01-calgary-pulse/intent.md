---
id: 01-calgary-pulse
status: draft
owner: Daniel
template: v1
---
# Intent: Calgary Pulse

History: Drafted by Claude on 2026-12-10, after the app was built, from its README and Daniel's answers on publishing. No interview. Not accepted.

## Problem
Public information about what is happening in and around Calgary sits in separate sources: city traffic incidents, provincial highway events, aircraft data, transit positions and traffic cameras. (Claude's reading of the README's layer list. Daniel has not stated why he built the app.)

This is a personal learning project. It is published as portfolio work: it is not really meant to be used, but it should be useful.

## Proposed outcome
- O1: One full-screen map shows incidents, highway events, helicopters, transit vehicles and traffic cameras, each layer with the age of its data.
- O2: Incidents can be replayed over time.
- O3: A reader can run it on their own machine from the README, with no packages to install.
- O4: A technical reader concludes that the author works in an organized way across the SDLC and uses AI with tests and documentation.

## Affected users and systems
- Users: the person running it; technical people reviewing the author's work.
- Systems: City of Calgary Open Data, Alberta 511, adsb.lol, OpenStreetMap tiles, a local Python server.

## Constraints
- C1: Free.
- C2: Runs on the user's own machine. No hosted demo, because the Alberta 511 and adsb.lol limits are meant for personal use.
- C3: Data licences are named. No claim of affiliation with any operator shown.

## Not in scope
- N1: A hosted public service.
- N2: Live transit outside Calgary (no feeds exist, per the README).

## Open questions
- Q1: What made you want to build it? Only needed if the Problem section above is wrong. (owner: Daniel)
- Q2: settled 2026-12-10. No API terms found; the general terms at https://511.alberta.ca/about/about allow non-commercial reuse. The code is published with a note, and holds no 511 data (Daniel approved the note).
