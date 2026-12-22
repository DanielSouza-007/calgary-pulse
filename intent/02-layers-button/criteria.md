# Make the Layers button easy to find

**Requirement (Daniel, 2026-12-22):** the colour scheme is good and minimalist, and a map can easily overload the screen. But first-time users do not find the Layers button, so they never see what the app can do. Improve the colours of the buttons and the overall look.

**Size:** small. Three files, no new data and no new tools.

## Questions
The owner was busy, so each default was used and is marked "assumed" below.
1. **Phones only?** The Layers button exists only on screens up to 760 px wide. On a computer the panel is always open. *Default: phones only.*
2. **How should a first visit show what the app can do?** *Default: one small hint under the button, once. Not a tour, and the panel does not open by itself.*
3. **How far does "overall look" go?** *Default: the buttons. No redesign.*

## Criteria
- **AC01.** On a phone, the closed Layers button is solid green with dark text and a layers icon. (stated: easier to find; the colour is assumed)
- **AC02.** The button is at least 44 px high, so it is easy to tap. (assumed)
- **AC03.** On a first visit on a phone, a hint under the button says "Turn on buses, trains and traffic cameras". It does not cover the title card. (stated: show what the app can do; the form is assumed)
- **AC04.** The hint goes away for good when the person opens the panel or closes the hint. If the browser blocks storage, the hint may come back on the next visit, and nothing else breaks. (assumed)
- **AC05.** While the panel is open, the button says "Hide" and is dark like the cards. (assumed)
- **AC06.** The play button and the selected time range are green, so they look like controls. (stated: button colours; which buttons is assumed)
- **AC07.** Only colours already in the app are used. The map, the cards and the markers look the same. On a computer nothing changes except AC06. (stated: the scheme is good)
- **AC08.** On a phone, the timeline shows only its start date, on one line, clear of the bars and of the selected time, also while scrubbing. (assumed; found while building, changed after the check)

**Left out:** the camera icon and its text (issue #2).

## For the builder
- Build from the requirement and this list. Where they differ, the list wins.
- Existing tests must pass. Do not change a test to make it pass. If a criterion, a test and the code disagree, stop and ask.
- The app has no automatic tests for its web page, so each criterion is checked in a browser at phone and computer size.
- When built, a new session checks the code against each criterion: met, not met or cannot tell, with the evidence.
