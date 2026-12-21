# Fix in-game clock dropping a minute at decimal hours

`formatGameClock` in `game/runtime/SeasonalClockModel.ts` used `Math.floor((safeHour - wholeHour) * 60)`. Binary floating point turned values such as `8.3` into `17.99999999999983` minutes, so the HUD showed `08:17` instead of `08:18`.

The minute calculation now adds a small epsilon before flooring and clamps the result to 59 minutes. Existing floor behavior and boundary values are unchanged.
