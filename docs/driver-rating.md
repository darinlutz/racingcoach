# Driver Rating

Driver Rating estimates demonstrated driving performance on a 1.00–10.00 scale, shown to two decimal places. It uses collector laps, track focus areas and compatible Expert Laps. It has no population ranking, race results, iRating, Safety Rating, licence or AI input. With no evidence the rating, classification and confidence are null. My Dashboard distinguishes **No Score - No Laps Driven**, pending processing and insufficient evidence.

This describes methodology **1.0** with the built-in defaults. For a particular assessment, check its saved configuration version. [Configuration](../src/lib/driverRating/config.ts) contains the complete anchor tables, limits and validation rules. [Session scoring](../src/lib/driverRating/session.ts), [statistics](../src/lib/driverRating/stats.ts) and [aggregation](../src/lib/driverRating/aggregate.ts) define rounding and edge cases.

## From uploads to evidence

1. [Session discovery](../src/lib/driverRating/sessionFinder.ts) keeps the lowest upload ID per lap key. Keys are scoped by simulator. Online the key uses subsession, session and lap number. Offline it uses track, car, session number, lap number and time. Online sessions group by simulator, subsession, session, car and layout. Offline groups split at a gap of at least 30 minutes or a decrease in lap number.
2. Wait 20 minutes after the last upload. Match a stored session by key, falling back for offline sessions to overlapping times for the same simulator, car and layout. Keep fingerprints of sorted lap keys for inspection. Unchanged evidence and shrinking sessions are skipped. Changed sets with more laps, or equal lap counts and more position laps, can replace the previous assessment. Offline identity is heuristic. Identical times can collide and a correction to CSV content alone does not change a lap key.
3. [Evidence collection](../src/lib/driverRating/evidence.ts) uses unexpired CollectorLaps metadata for the whole session. Where focus areas exist, it samples up to 40 positive-time, non-pit laps evenly from first to last, before final clean-lap filtering. It reads CSVs through existing Postgres/R2 storage and runs Debrief Coach's `measureDebriefSession`. Missing CSVs can reduce area coverage. The rating tables store derived evidence only.
4. The session is wet when a strict majority of known conditions are wet. Ties count as dry and no observations give unknown. Exclude pit-out, pit-road, over 5% missing samples, black flag, off-track, positive incidents, conflicting known wetness and nonpositive times from clean candidates. Remove times above 107% of the candidate median for pace, consistency spread and technique. Retain those slow laps in the mistake calculation. Every lap still contributes to clean driving.
5. An assessment needs at least three total laps and one available category with positive weight. Consequently an incident-only session can affect the rating. Even a session with no representative pace can receive a score from clean driving alone. Treat sparse assessments cautiously.

## Session score

For every metric with anchors, interpolate between adjacent points using `y₀ + (x − x₀)(y₁ − y₀)/(x₁ − x₀)`. Use the nearest endpoint outside the table. For example, a 1.5% pace deficit falls halfway between 88 at 1% and 75 at 2%, giving 81.5. For each weighted mean use `Σ(weight × score) / Σ(weight)` over available, positively weighted inputs. This applies within categories and across categories. No available inputs means unavailable. Category scores and session performance retain four decimals.

The following weights are percentages. SD uses the population denominator. Robust variation is `100 × 1.4826 × median(|x − median(x)|) / median(x)`, so a second of variation has less impact on a longer lap. Area statistics generally require three comparable runs per area. Where multiple areas qualify, average the per-area statistics equally unless specified otherwise.

| Category | Weight | Metric inputs and internal weights |
| --- | ---: | --- |
| Pace | 25 | At least three pace laps. Sort times ascending and take the median of the fastest `ceil(n/2)`. Score `100 × (representative / expert − 1)` alone. |
| Consistency | 20 | At least four pace laps. Robust lap variation 55, mean robust area variation 25, fraction of clean candidates over 102.5% of the filtered median 20. Cap at measured pace score + 35 when available. |
| Clean driving | 15 | Exponential score from all laps, detailed below. |
| Braking | 10 | Areas with median peak brake ≥10%. Brake-point SD in feet 40, peak pressure SD in percentage points 20, mean of median coast seconds 25, pooled share with ≥5% brake at turn-in 15. Requires qualifying brake points. |
| Throttle | 10 | Mean reapplications after pickup 40, pickup location SD in feet 30, pooled median seconds from pickup to full throttle 30. Requires measured corrections. |
| Steering | 10 | Mean excess reversals `max(0, reversals − 1)` 60, peak angle variation `100 × SD / mean` for mean peaks ≥10° 40. Requires reversal measurements. |
| Racing line | 5 | Mean of per-area median absolute maximum offsets in metres from the driver's own fastest area line. Exclude the reference run and require at least two offsets. |
| Stability | 5 | Fraction of measured runs with peak sideslip ≥7°, pooled over at least three runs. |

**Incident calculation.** For each lap let `p` be recorded points, using zero for missing points. Compute `q = (p / 2) × (0.5 if p ≥ 4 else 1)`. The lap penalty is `min(2, max(offTrack ? 1 : 0, q))`. Taking the larger signal avoids adding two reports of one event, though independent events on one lap can be understated. Four or more points suggest possible contact with uncertain responsibility. For N laps and estimated distance D in km, divide summed penalties by `sqrt(N × D / 4.5)`, or by N without track length. Round this rate to four decimals and score `100 × exp(−3 × rate)`.

**Reference quality.** The adapter selects an Expert Lap by simulator, case-insensitive trimmed car name and track name matching through Track Data. It caches measurements for 30 minutes. A known wet session requires a known wet reference and a wet reference requires a known wet session. Otherwise unknown wetness on either side multiplies reference confidence by 0.85. A known track temperature difference above 15°C from the session median multiplies it by 0.6. These factors change evidence weight, never lap times. Current Expert Laps supply neither condition, so wet pace is unavailable and dry or unknown sessions use reduced confidence. Missing pace drops out of the session mean. Area time losses, minimum and exit speed differences, ordinary lap SD, longest clean run and stint slope provide diagnostics without separate points.

**Coverage.** With less than half the configured category weight measured, career confidence cannot exceed Developing. With less than 75% it cannot exceed Established. A clean-driving score of 100 alone is insufficient, as are pit-only sessions without incident evidence.

**Session confidence.** Let `f(x) = min(1, x)`. Pace uses reference confidence × `f(pace laps / 8)`, consistency uses `f(pace laps / 10)`, and clean driving uses `f(total laps / 10)` multiplied by 0.6 if no lap has incident points data. Partial points coverage gets no such discount. Other categories use `f(measured runs / 30)`, capped at 0.6 for approximate stability. Session confidence is the sum of configured weights times category confidence divided by **all** configured weight, including unavailable categories at zero confidence.

## Longitudinal estimate and display

Replay one assessment per session key in end-time order, breaking ties by key. An insufficient session contributes nothing. For each available category, let `x` be its session score, `c` its confidence, `L` its evidence laps (all laps for clean driving, pace laps otherwise), `M` its prior mean and `E` its prior accumulated evidence. Count prior sessions with the same simulator, car and layout in the last 30 days among the last 100 assessed sessions as `k`.

```text
repetition = max(0.5, 1 / (1 + 0.15 × k))
e = c × min(1, L / 10) × repetition
α = max(e / (E + e), 0.10 × min(1, e))
M′ = M + α × (x − M)
E′ = min(10, E + e)
```

Clamp subsequent learning rates to the configured maximum (default 1). Skip zero evidence. The first positive observation initializes the mean to its own score. Round means and evidence to six decimals. Two equally evidenced initial sessions each contribute half. At the cap a full observation closes 10% of the gap. Repetition slows updates but cannot prevent one combination dominating after enough sessions. Inactivity leaves estimates unchanged, including old pace evidence when later sessions lack references.

Compute performance P as the weighted mean of category means with positive evidence. Evidence controls learning speed, with no further confidence discount in P. Context estimates use the same update on session performance with `e = session confidence × min(1, total laps / 10)` and no repetition factor. Contexts include simulator, car, racing discipline where known, physical track, layout, car/layout and known wet/dry conditions. Their curve values omit proficiency gates. Racing discipline can be much broader than a vehicle class such as GT3.

The ungated rating is `1 + 9 × (clamp(P, 0, 100) / 100)^3`. Its inverse is `100 × ((R − 1) / 9)^(1/3)`. P of 50, 75, 90 and 99 gives approximately 2.1, 4.8, 7.6 and 9.7. The cubic concentrates high ratings near excellent performance and amplifies score changes near the top. The additional difficulty comes from tight physical anchors and simultaneous evidence requirements. The curve alone actually needs fewer P points per rating point near the top.

Confidence is the highest row meeting **all three** minimums. Counts include every lap of assessed sessions. This label measures exposure and diversity. Category coverage caps the label as described above. It does not directly measure variability, reference quality or statistical uncertainty. The category evidence indicator separately reports accumulated evidence divided by its cap.

| Confidence | Laps | Sessions | Distinct combinations |
| --- | ---: | ---: | ---: |
| Provisional | 1 | 1 | 1 |
| Developing | 25 | 3 | 1 |
| Established | 100 | 8 | 2 |
| High | 500 | 20 | 3 |

Round half up to hundredths to test each reached band from Elite down through Highly Skilled. A failed requirement caps the internal value at `band floor − 0.005 − 0.000001` before checking lower bands. The resulting plateaus can cause jumps when requirements clear. Use the stored displayed value for classification and change, since the four-decimal internal snapshot can round away that small offset. Lower band floors are Rookie 1.0, Novice 2.0, Intermediate 4.0 and Advanced 6.0.

| Band | Floor | Pace | Consistency | Clean | Technique | Each measured positive-weight category | Laps / sessions / combinations | Confidence |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| Highly Skilled | 7.5 | — | 60 | 65 | — | 40 | 0 / 1 / 1 | Provisional |
| Expert | 8.5 | 85 | 78 | 80 | 70 | 55 | 100 / 5 / 2 | Established |
| Elite | 9.5 | 93 | 88 | 90 | 80 | 65 | 300 / 10 / 3 | Established |

Technique is the arithmetic mean of available braking, throttle and steering estimates. At least one suffices. Expert effectively needs eight sessions through Established. Without any pace evidence the maximum is 8.49. A displayed 10.00 needs an uncapped rating of at least 9.995 and all gates.

For an existing category, attribute `weight × change in mean / new available weight` of the change in P. Attribute the residual to coverage. Convert shares to rating points using the change in uncapped rating divided by the change in P, or the curve derivative for zero change. Record the change in the cap adjustment separately. Displayed change uses consecutive rounded ratings, so equal hundredths show no movement. Inspect revision reasons before interpreting a correction, backfill or configuration change as driver progress.

## Calibration and limits

Use `DRIVER_RATING_HTTP_TEST=1` with the disposable database after `npm run build` to include the standalone server and authorization tests. Run `node --experimental-strip-types --test scripts/driver-rating.test.mjs` from the repository root. For the engine and hypothetical scenarios together, run `npm run test:driver-rating`. The [PostgreSQL suite](../scripts/driver-rating-db.test.mjs) is skipped unless `DRIVER_RATING_TEST_DATABASE_URL` points to a fresh disposable local database without a racingcoach schema. Never use the application database for this suite.

The following results (recorded when the rating showed one decimal place) use the [fixture generator](../scripts/driverRatingFixtures.mjs) and the [test suite's](../scripts/driver-rating.test.mjs) `career(name, 40)` with default configuration, seeds 1000–1039, rotating COMBOS and one session per day. Read the first timeline snapshot and final replay snapshot. Each profile finished with 600 laps and High confidence.

| Synthetic profile | First displayed | Final P | Final displayed | Classification |
| --- | ---: | ---: | ---: | --- |
| rookie | 1.3 | 34.1616 | 1.4 | Rookie |
| novice | 2.4 | 57.2236 | 2.7 | Novice |
| intermediate | 4.9 | 77.1521 | 5.1 | Intermediate |
| advanced | 7.3 | 88.7370 | 7.3 | Advanced |
| expert | 8.4 | 96.4179 | 9.1 | Expert |
| elite | 8.4 | 99.1323 | 9.8 | Elite |

The [telemetry checks](../scripts/driver-rating-telemetry.test.mjs) also compare the seven repository Ferrari CSVs with the lap times in their filenames. All seven agree within 0.1 seconds. The Red Bull Ring S0 session has 54.414, 57.179 and 81.750 second laps. The last is excluded as slow and the other two are insufficient to establish consistency. The three Spa files have no steering observations. These short sessions do not establish a real-world skill distribution.

The synthetic profiles are controlled tests of derived inputs. They establish neither population validity nor real CSV extraction accuracy. Before wider rollout, compare against retained sessions reviewed by coaches across cars, layout lengths, wetness, channel coverage and driving styles. Investigate anomalous scores and exclusions without targeting a predetermined distribution.

- Traffic, yellows, damage, formation laps, fuel, tyres, setup and physics changes have no independent correction. Slow laps can reflect external conditions. Without a reference, slow repeatable laps can score well.
- Focus areas need mapped boundaries. Their measurements cannot establish an optimal line, fault for contact, intentional modulation, ABS or traction-control necessity, lockups or wheelspin. Generic geometry makes sideslip approximate. Fixed thresholds can favour particular vehicles and techniques.
- Confidence and proficiency gates use aggregate counts. A rare measured category can retain full weight for a long time. Inspect coverage and evidence before drawing conclusions.

## Persistence, coaching and access

[Schema](../src/lib/driverRating/schema.ts) is installed by `ensureUserSchema` in PostgreSQL's racingcoach schema. [Storage](../src/lib/driverRating/store.ts) uses a per-driver processing advisory lock and a transactional advisory lock for publishing state, history and contexts. Session upserts precede publication. A crash between those steps can require a rebuild. Replay reads the driver's saved measurements and results, so cost grows with session count without fetching lifetime CSVs. Matching history prefixes allow appends. Rewrites preserve superseded history.

| Tables | Purpose |
| --- | --- |
| DriverRatingConfigs, DriverRatingAudit | Versioned parameters with one active configuration, administrative actions and processing records |
| DriverSessionAssessments | Per-user session keys, fingerprints, status, retries, exclusions, compact metrics and results |
| DriverRatingStates, DriverRatingHistory, DriverContextPerformance | Current authoritative profile, changes with session and configuration references, context estimates |
| DriverCoachingAssessments | Revision, language, debrief reference, facts, recommendations and optional generated wording |
| DriverRatingQueue, DriverRatingJobs | Pending drivers and resumable administrative work |

The signed-in driver's `GET /api/driver-rating` returns a private uncached view. The dashboard reads stored results and up to 30 recent history points without downloading telemetry. Open `/admin/driver-rating` for management. Admin routes under `/api/admin/driver-rating` require Admin authorization. Inspector lookups are audited. The simulator can compare a candidate configuration with the active one against stored measurements without publishing a rating. The [hypothetical simulator](../src/lib/driverRating/scenario.ts) also accepts prior means, exposure, new scores and confidence. It models one point per incident lap with unknown track length and no recent repetition history.

[Recommendations](../src/lib/driverRating/recommendations.ts) combine the last five assessed sessions. Sum category weight fraction × remaining category headroom fraction × confidence × `0.8^age` × rank factor (1 for the first weakness, 0.6 otherwise) per recommendation within a category. Keep the newest details. The latest eligible saved debrief can supply its first practice item. Check the named track and car because the latest debrief can concern different driving. [Coaching](../src/lib/driverRating/coach.ts) can use the configured `driverRating` AI feature to phrase the facts. Structured validation and a numeric check limit unsupported statements. Deterministic fallback remains available. Refreshing coaching does not rescore driving.

Hourly cleanup clears detailed lap evidence once the last constituent lap expires, retaining compact metrics and ratings. Finished jobs age out after 90 days and audit records after three years. Driver-owned rating records cascade on account deletion. Audit and configuration attribution can become null. Personal data export includes the derived profile and assessments. Check privacy erasure separately from ordinary lap expiry.

## Progress notes

After the scan assesses a driver's settled sessions and rebuilds the rating, the progress agent ([progressNotes](../src/lib/progressNotes/)) writes one note per session that ended in the last 3 days (`"DriverProgressNotes"`, one per session key, the latest 50 kept). [Rules](../src/lib/progressNotes/rules.ts) compare the session's stored measurements with the driver's previous assessed session of the same simulator, car and track (best lap, lap-time variation, incident points per lap, category scores that moved 3 points or more), take the rating after it from its history row, and check the last saved debrief's practice areas there against this session's. The two practice areas are the largest time losses to the reference by focus area, else the worst areas the weakest measured categories name. The AI (the site's own `driverRating` call) words the facts in two to four sentences and writes a two-sentence item per area; an answer with a number the facts don't hold, or items that fail `practiceProblem`, gets one rewrite and is then replaced by the dictionaries' fixed words (`driverRating.progress`).

My Dashboard shows the newest note under the Driver Rating (Since Your Last Session). The collector's first pit exit asks `GET /api/collector/debrief-practice`, which now says the newest unplayed note from the last 14 days once (marking it and any older ones played), followed by its practice drills when it was written for the same car and track, in place of the last debrief's; no collector change was needed. Notes are in the `driverRating` privacy category (export and erasure).

## Production rollout

The approved launch enables **Everyone** and queues a historical backfill for every account with retained laps. The live server performs both writes in the schema transaction and records the `driver_rating_launch_v1` marker in SiteSettings. Restarts respect subsequent Admin changes and never repeat the launch. Development and test databases stay off by default.

1. After main passes CI, Render deploys the web service. On schema initialization look for the Driver Rating launch job ID in the service log.
2. Follow the job in Admin → Driver Rating → Recalculation. The worker processes up to five drivers per 30-second tick in user-ID order. Sessions still uploading return to the normal queue with historical eligibility. The scan handles up to 20 drivers every two minutes after 20 minutes without uploads.
3. Check failed sessions, insufficient evidence, reference coverage, database load, R2 traffic and AI spend. Accounts without retained laps remain eligible and see the empty state until they drive. Expired telemetry cannot be recovered.
4. To pause, set rollout to Off. Cancel unwanted jobs in Recalculation. Cancellation preserves completed work and may allow the current batch to finish. Re-enable Everyone to resume a paused job. Use a dry run and obtain separate approval before another production-wide recalculation.

### Choose the correct job

| Job | Effect |
| --- | --- |
| `backfill` | Discover retained sessions including pre-activation driving. Assess eligible new or changed evidence and rebuild on successful work. |
| `rebuild` | Replay stored assessments, rescoring saved metrics when the configuration version differs. A dry run enumerates drivers only. Use the simulator to estimate score changes. |
| `recalculate` | Remeasure retained sessions, even when unchanged, and rebuild. The inspector can target one session. Incomplete or unsettled laps cannot replace a fuller assessment. |

Saving a configuration and activating it are separate operations. Record the change rationale and compare candidates before activation. The Admin configuration endpoint requires `ACTIVATE` and automatically queues a population rebuild. Review scope and obtain approval before activating in production. Verify both the active version and the returned job ID. The activation, job and audit writes share a transaction. Profiles can temporarily reflect different versions while the job runs. Retain the matching code revision with each methodology version. Replaying metrics can change scoring anchors, weights, gates and history parameters. It cannot retroactively change which laps were filtered, the stored incident penalty, slide detection, reference selection or other measurements. A replacement Expert Lap alone does not invalidate session fingerprints. Such changes need deliberate remeasurement while source data remains available. Expired raw telemetry cannot be reconstructed from summaries.
