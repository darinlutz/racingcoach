# RacingCoach car drawings

Vehicle-specific engineering SVG drawings for RacingCoach, generated from licensed 3D models
with an orthographic feature-edge pipeline. 1 SVG unit = 1 mm.

Each car folder contains five views (left side, right side, top, front, rear), an anchors JSON
with normalized [0,1] coordinates (wheel centres, axles, contact patches, splitter/diffuser,
ride-height references), model-render reference PNGs, and validation notes.

Status: DRAFT, unverified against official homologation drawings. See each folder's
VALIDATION-NOTES.md for sources, licences, scaling and known limitations.

## Cars
- huracan-gt3-evo/ — Lamborghini Huracan GT3 EVO (wheelbase 2645 mm)
- ferrari-296-gt3/ — Ferrari 296 GT3 (wheelbase 2660 mm)
- corvette-z06-gt3r/ — Chevrolet Corvette Z06 GT3.R (wheelbase 2710 mm, estimated; model CC BY-NC-SA 4.0, used with its author's permission)
- ford-mustang-gt3/ — Ford Mustang GT3 (wheelbase 2720 mm, estimated)
- acura-nsx-gt3-evo/ — Acura NSX GT3 Evo (wheelbase 2630 mm)
- aston-martin-vantage-gt3-evo/ — Aston Martin Vantage GT3 Evo (wheelbase 2704 mm)
- audi-r8-lms-evo-ii-gt3/ — Audi R8 LMS GT3 Evo II (wheelbase 2650 mm)
- bmw-m4-gt3-evo/ — BMW M4 GT3 EVO (wheelbase 2917 mm)
- mclaren-720s-gt3-evo/ — McLaren 720S GT3 Evo (wheelbase 2670 mm)
- mercedes-amg-gt3-evo-2020/ — Mercedes-AMG GT3 Evo (2020) (wheelbase 2630 mm)
- porsche-911-gt3-r-992/ — Porsche 911 GT3 R (992) (wheelbase 2507 mm)

Traced sets from darinlutz/five-more-fast-cars (scripts/importTracedCarDrawings.mjs; not to scale):
- toyota-gr86/, mazda-mx5-cup/, nascar-camaro-zl1-next-gen/, mercedes-amg-f1/, ferrari-296-gt3/
- ford-riley-daytona-prototype/, porsche-919-hybrid/, porsche-963-gtp/, hpd-arx-03b/
- Class drawings, each shared by a group of cars: stock-car/ (CC BY-NC 4.0), indy-car/, off-road-truck/, rally-cross/, late-model/, winged-sprint/
