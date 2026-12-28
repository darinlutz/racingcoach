# Vehicle Asset Studio implementation plan

## Discovery and architecture

The local racingcoach_dev snapshot contains 205 Cars, 43 SimulatorCars and zero CarModelAssets. Lamborghini Temerario GT3 has a Cars row and a catalog photograph. Its length, width and wheelbase are empty. Production inventory was outside this inspection.

| Responsibility | Existing implementation and integration decision |
| --- | --- |
| Canonical identity | Cars.id identifies the physical vehicle. SimulatorCars.car_id links simulator records. Keep distinct generations separate. The pilot requires exactly one record named Lamborghini Temerario GT3 and its curated iRacing key lamborghinitemerariogt3. Never use the resolver's visual fallback to establish identity. |
| Versions, files and approvals | CarModelAssetManager, carModelStore, carModelStorage and checkGlb already implement immutable versions, private delivery, review, activation and rollback. Preserve the current active model throughout generation. |
| Processing and manifests | Car Enhancement Studio already persists source hashes, settings, leased jobs, per-agent executions, artifacts, validation, worker capabilities and publication history. Extend these records with provider inputs and tasks at the source boundary. |
| Local processing | local-ai/car-enhancement runs deterministic Blender scripts for rigging, finishes, photography and validation. Its authenticated worker pulls from Render. Keep Blender on the Mac. |
| Rendering | Car3DViewer and threeModels power the R3F viewer. Lap Compare has its own deck.gl pose and lite mesh. Setup Suspension uses wheel anchors. VirtualCars and liveCarsStore handle circuit traffic. Validate the runtime and LOD contract independently in each renderer before changing defaults. |
| AI and activity | local-ai/gateway.ts and src/lib/localAi supply inference routing and activity. aiModels manages feature choices. The pilot has a deterministic catalog reference. local-ai/images/server.py already provides local image generation and editing via the gateway. Later generated references and visual QA should record model, prompt, cost and evidence with each revision. Meshy reports credits separately. |
| Background work and notifications | src/instrumentation.ts starts existing job processors. Reuse its Node lifecycle for provider polling. ownerNotifications and spendMonitor are existing reporting integration points. |
| Additional consumers | Setup Aerodynamics, Visual Coaching and AI Race Broadcast need feature-specific verification before they can consume animated capabilities. A working showroom preview establishes only source delivery. |

## Implementation sequence

1. Add a single-model Meshy pilot to the existing admin studio. Reserve one durable generation, record its task ID, poll independently of the browser, archive its GLB and create an uploaded model version. Review it in the existing viewer. Gate expansion on a real provider result.
2. Extend the existing enhancement manifest with a schema version, physical identity, dimension evidence, input hash, axle origin, transformation matrix, four LOD files and hashes, verified component pivots, material names, capabilities and validation results. Keep the current meter-based +X forward, +Y left, +Z up convention and matrix adapter for Three.js. Require measured agreement across LODs before publication.
3. Extend Blender processing and its deterministic fixtures for four independently rotating wheels, steering, light functions, pivot stability and supported suspension. Feed reference images and consistent rendered views to local vision QA. Keep unverified features explicitly unsupported.
4. Unify catalog selection, provider budgets, reference provenance, queue, revision comparison and approval around these tables. Extend the existing publication pointer and rollback history. Add runtime animation and LOD selection one consumer at a time. Exercise a representative set and measure full-grid frame times before enabling batch work.

## Configure and run generation

The studio's car picker lists the cars generation covers (`GENERATION_CARS` in `src/lib/vehicleGeneration/cars.ts`): the Lamborghini Temerario GT3, the six touring cars that share the TouringCar template (hyundaivelostern, cadillacctsvr, jettatdi, hyundaielantracn7, kiaoptima, hondacivictyper) and the templates below. The picker starts on Select Car. Each entry names its iRacing car path, its exact Car Data name and its catalog photograph, shown beside the picker. Each car's stage shows in the picker: Enhanced (its own active model has an enhancement publication), Own model, not enhanced, Generated, not active, Generating, Needs attention, Not generated (shared model) or Not generated. A model several cars share is never counted as a car's own. A new car goes in `GENERATION_CARS` with its photograph and Car Data name.


On the Mac, set the following in the repository's ignored .env.local and run npm run dev. On Render, set them under the web service's Environment settings and redeploy the build containing the pilot.

| Variable | Value |
| --- | --- |
| MESHY_API_KEY | Server-side API key from the Meshy developer dashboard. |
| MESHY_PILOT_CREDIT_LIMIT | Total Meshy credits generation may reserve across every car, 30 per textured 2K model (`CREDITS_PER_MODEL`). Zero or unset disables new submissions. Reservations are counted in the database under an advisory lock, so the total holds across servers and restarts; a declined submission gives its credits back. Raise it by 30 for each further model. |
| BROADCAST_VIDEO_S3_ENDPOINT | Cloudflare R2 S3 API endpoint from the existing model bucket settings. |
| BROADCAST_VIDEO_S3_BUCKET | Existing private model bucket name. |
| BROADCAST_VIDEO_S3_ACCESS_KEY_ID and BROADCAST_VIDEO_S3_SECRET_ACCESS_KEY | S3 credentials with object read/write access to that bucket. Browser access uses the existing signed-in site route. |
| CAR_MODEL_DEV_STORAGE_DIR | Absolute persistent local folder for development with no R2 credentials. R2 takes precedence when configured. Copy both the raw object and model object before switching stores. |

Sign in as Admin, open Car Enhancement Studio and choose **Test Meshy connection**. Pick the car, inspect its catalog photograph and choose **Generate**. The app submits that exact JPEG to Meshy API v2 Image to 3D, with Meshy 7.5 geometry, Meshy 7 PBR texturing and a 100,000 triangle remesh target. The task runs at Meshy. The site collects progress, consumed credits and the result, including while the admin is away. The status persists across server restarts. A car whose own active approved, unshared model already exists is not generated again.

On first access, ensureStudio creates VehicleGenerationPilot under the existing studio migration lock, one row per car path (`car_key`, the primary key; the earlier single Temerario row is kept as `lamborghinitemerariogt3`). Each row records the requesting admin, Cars ID, input checksum, provider task ID, progress, credits, raw key and model ID. Source bytes are archived under vehicle-generation/{carKey}/{taskId}/{sha256}.glb. A valid model also goes through the standard car-models/{carId}/{sha256}.glb upload path. Both keys are private. Keep the raw archive for later Blender reprocessing. The existing viewer requires a self-contained uncompressed GLB under 40 MiB. Incompatible output goes to **Needs review** with validation codes. The raw download cap is 128 MiB.

**Automatic preparation.** When a model arrives, its row is marked for preparation (`prepare_status` pending). The Mac's car-enhancement worker, between enhancement jobs, claims it over the signed worker API (`prepareClaim`, leased for 15 minutes, three attempts), downloads it (`prepareSource`, checksum checked), runs `blender/prepare_generated.py` with Car Data's wheelbase (else its length) for scale, and sends the result (`prepareFinish`). The site checks it like an upload and saves it as the car's next version, Uploaded, with the normalization and wheel anchors the cleanup measured, so it arrives ready for the agents. A failure is shown in the studio with the script's error; **Prepare on the Mac** queues it again (also for a model generated before this was automatic). `npm run car:prepare` still prepares a version by hand, with options such as `--mirror-box` the automatic run doesn't use.

Once a prepare is saved, the car's earlier versions that aren't active (the raw Meshy model, which is one mesh with one material and no separate wheels, and any earlier prepare) leave the studio's model list. A link to one opens the version that replaced it, and the studio refuses to enhance one, as every check would fail (`REPLACED_SQL` in `src/lib/carEnhancement/store.ts`).

When a prepared car comes out backwards (headlights at the back, the rear wheels steering), the generation panel's **Swap front/back** button (shown once the prepare is done) prepares the raw model again turned round 180° (`requeuePrepare(carKey, true)` toggles `"VehicleGenerationPilot".prepare_swap`, which the worker passes to `prepare_generated.py` as `--swap-front`; wheels are found and named after the turn). The result is the car's next version; enhance that one. Pressing it again turns it back, and a new generation clears it.

**Inspect model** opens the generated version in the studio's original-model viewer. Once the Mac has prepared it (scale, wheels, materials), enter verified normalization and credit in Admin → 3D Car Models before approval. Activating a car's own model takes only that car out of a model it shared with others (`detachFromSharedVersions` in `src/lib/carViews/sharingDb.ts`); the other cars keep the shared model. Activation and rollback use that page's existing version controls. To process an enhancement, open its source model in the studio, select settings and agents, and queue the revision on the Blender worker.

If the site loses the submission response, open Meshy's API task list and pick the car and enter the existing task ID in the studio. **Resume existing task** verifies the original reference image checksum before reconnecting. A provider read or storage error backs off and retries. A failed provider task is terminal. HTTP 401 indicates key configuration, 402 indicates account credit or plan limits and 429 indicates provider throttling. Verify bucket permissions and free local disk space for repeated archive failures. Completed candidate bytes can be inspected after the provider's signed URL expires.

Official provider references: [Image to 3D](https://docs.meshy.ai/api/v2/image-to-3d.md), [tasks](https://docs.meshy.ai/api/v2/tasks.md), [credits](https://docs.meshy.ai/api/pricing.md).

## Existing Mac enhancement worker

Install Node 24 and Blender in /Applications/Blender.app. From the repository run npm ci. In ~/.config/racingcoach/car-enhancement.env set CAR_ENHANCEMENT_SITE_URL to the site origin, CAR_WORKER_ID to a stable worker name and CAR_ENHANCEMENT_SECRET to the same random secret of at least 32 characters as the web service. Use chmod 600 on the environment file. CAR_BLENDER_PATH can point to another Blender app executable. Set CAR_OLLAMA_MODELS to a comma-separated list of installed local model names to enable local planning and visual review. local-ai/car-enhancement/ai.ts checks the worker's advertised model list and validates its structured output.

For a foreground check run:
```sh
node --env-file="$HOME/.config/racingcoach/car-enhancement.env" local-ai/car-enhancement/worker.ts --once
```

Install and start the existing LaunchAgent once, then restart with kickstart after configuration changes:
```sh
python3 local-ai/car-enhancement/launchd/configure.py
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/app.racingcoach.car-enhancement.plist"
launchctl kickstart -k "gui/$(id -u)/app.racingcoach.car-enhancement"
```

The existing Virtual Circuit runtime selects minimal, low, medium, high and ultra by projected size, focus and device performance, with hysteresis. Map the requested master and four deployment LODs onto these established delivery levels after validating consistent pivots and materials. The source-only pilot makes no articulation claim.

## Templates and regenerating a car

- **Templates** (`McLaren_GT_Template`, `Mercedes_GT_Template`, `Ferrari_GT_Template`, `BMW_GT_Template` (BMW M4 GT3 EVO), `Ford_GT_Template` (Ford Mustang GT3), `Chevrolet_GT_Template` (Chevrolet Corvette Z06 GT3.R) `AstonMartin_GT_Template` (Aston Martin Vantage GT3 EVO), `AudiRS3_Template` (Audi RS 3 LMS TCR; the Audi RS3 LMS Gen2 TCR shares it), `RenaultClio_Template` (Renault Clio R.S. V), `MazdaMX5_Template` (Global Mazda MX-5 Cup), `ToyotaGR86_Template` (Toyota GR86), `StockCar_Template` (NASCAR Gen 4 Cup), `Prototype_Template` (Acura ARX-06 GTP), `BigFormula_Template` (Mercedes-AMG F1 W13 E Performance) and `SmallFormula_Template` (Dallara DW12) in `GENERATION_CARS`): one model several cars share. Each is generated from its car's catalog photograph and saved as a version of that car (the holder), shared with the cars ticked under "Cars that use …" in the studio (which lists only cars without an enhanced model, plus those already ticked) (Save cars: `POST /api/admin/vehicle-generation` `{ action: 'assign', carKey, sharedCarIds }`). The assignment is kept on the generation (`shared_car_ids`, and `car_keys`: the holder's path plus each assigned car's known iRacing path), given to the generated and prepared versions, and once the template has a model, saved on its newest version with `updateCarModelSharing`, so an active template takes over those cars at once. A template only assigned has the state `Not generated`, which holds no credits.
- **Retired generations** (`RETIRED_GENERATIONS`: audirs3lms, audirs3lmsgen2, renaultcliocup, audirs3gen2_template): the Audis' and the Clio's own generations, replaced by their templates, and the AudiRS3Gen2 template, as the Gen2 shares `AudiRS3_Template`. The studio's first load deletes their rows, freeing their credits, and the models they made with their files (`deleteCarModel`), so the Audis have no model and the Clio keeps the old TouringCar copy until their templates are generated and activated.
- **Generate a new model with Meshy**: a car whose own active model didn't enhance well can be generated again from its photograph (`replace`); the current model stays active until the new version is activated.
- **Credits**: `MESHY_PILOT_CREDIT_LIMIT` is RacingCoach's own cap; the credits themselves are bought in the Meshy account (meshy.ai → Settings → Subscription / Credits). `GET https://api.meshy.ai/openapi/v1/balance` shows the balance.

## When the studio says the sign-in has ended

Sign-ins last 7 days and aren't renewed while in use. Once one ends, every studio request is refused (401 or 404,
like any Admin route), so nothing reaches Meshy and no credits are spent. The studio then says "Your sign-in has
ended. Log in again, then reload this page." (`signedOut` in `studioUi.ts`) rather than a bare "Not found", which
looked like Meshy failing.
