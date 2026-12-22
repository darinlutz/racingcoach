import type { PoolClient } from 'pg';

// The number of corners per lap of every iRacing track layout, as iRacing's Data API reports it
// (corners_per_lap in /data/track/get), taken from Brakinglab's iRacing track guide in October 2026.
// trackId is the name iRacing gives the layout in the session info (WeekendInfo.TrackName, e.g.
// "monza full"): its folder under iRacing's tracks folder, lowercase with spaces for the slashes, from
// iRacing's "Filepath for active iRacing tracks" list (December 2025) and Lovely Sim Racing's track
// data. It is null for the layouts neither of them has, mostly ones released after that list.
// They are seeded once into racingcoach."TracksNumberOfCorners"; after that the table is the source of
// truth. iRacing counts every kink, so long tracks are high (the Nordschleife has 154).

export type TrackCorners = {
  trackId: string | null;
  track: string;
  config: string;
  corners: number;
};

export const TRACK_CORNERS: TrackCorners[] = [
  { trackId: 'kentucky legend', track: '[Legacy] Kentucky Speedway - 2011', config: 'Legends', corners: 4 },
  { trackId: 'kentucky oval', track: '[Legacy] Kentucky Speedway - 2011', config: 'Oval', corners: 4 },
  { trackId: 'michigan2014', track: '[Legacy] Michigan International Speedway - 2009', config: 'Default', corners: 4 },
  { trackId: 'phoenix rallycross nojoker', track: '[Legacy] Phoenix Raceway - 2008', config: 'Dirt Road', corners: 9 },
  { trackId: 'phoenix oval', track: '[Legacy] Phoenix Raceway - 2008', config: 'Oval', corners: 4 },
  { trackId: 'phoenix rallycross', track: '[Legacy] Phoenix Raceway - 2008', config: 'Rallycross', corners: 9 },
  { trackId: 'phoenix road', track: '[Legacy] Phoenix Raceway - 2008', config: 'Road Course', corners: 13 },
  { trackId: 'pocono east', track: '[Legacy] Pocono Raceway - 2009', config: 'East', corners: 13 },
  { trackId: 'pocono international', track: '[Legacy] Pocono Raceway - 2009', config: 'International', corners: 7 },
  { trackId: 'pocono north', track: '[Legacy] Pocono Raceway - 2009', config: 'North', corners: 7 },
  { trackId: 'pocono oval', track: '[Legacy] Pocono Raceway - 2009', config: 'Oval', corners: 3 },
  { trackId: 'pocono south', track: '[Legacy] Pocono Raceway - 2009', config: 'South', corners: 10 },
  { trackId: 'silverstone gp', track: '[Legacy] Silverstone Circuit - 2008', config: 'Grand Prix', corners: 17 },
  { trackId: 'silverstone historicgp', track: '[Legacy] Silverstone Circuit - 2008', config: 'Historical Grand Prix', corners: 10 },
  { trackId: 'silverstone international', track: '[Legacy] Silverstone Circuit - 2008', config: 'International', corners: 10 },
  { trackId: 'silverstone national', track: '[Legacy] Silverstone Circuit - 2008', config: 'National', corners: 6 },
  { trackId: 'silverstone southern', track: '[Legacy] Silverstone Circuit - 2008', config: 'Southern', corners: 5 },
  { trackId: 'texas legendsoval', track: '[Legacy] Texas Motor Speedway - 2009', config: 'Legends Oval', corners: 2 },
  { trackId: 'texas oval', track: '[Legacy] Texas Motor Speedway - 2009', config: 'Oval', corners: 4 },
  { trackId: 'texas roadcourse', track: '[Legacy] Texas Motor Speedway - 2009', config: 'Road Course Combined', corners: 10 },
  { trackId: 'texas infieldrclong', track: '[Legacy] Texas Motor Speedway - 2009', config: 'Road Course Long', corners: 8 },
  { trackId: 'texas infieldrcshorta', track: '[Legacy] Texas Motor Speedway - 2009', config: 'Road Course Short A', corners: 5 },
  { trackId: 'texas infieldrcshortb', track: '[Legacy] Texas Motor Speedway - 2009', config: 'Road Course Short B', corners: 7 },
  { trackId: 'adelaide', track: 'Adelaide Street Circuit', config: 'Default', corners: 14 },
  { trackId: 'algarve gp', track: 'Algarve International Circuit', config: 'Grand Prix', corners: 15 },
  { trackId: 'algarve gpchicane', track: 'Algarve International Circuit', config: 'Grand Prix - Chicanes', corners: 16 },
  { trackId: 'algarve moto', track: 'Algarve International Circuit', config: 'Moto', corners: 15 },
  { trackId: 'algarve motochicane', track: 'Algarve International Circuit', config: 'Moto - Chicanes', corners: 15 },
  { trackId: 'california competition', track: 'Auto Club Speedway', config: 'Competition', corners: 19 },
  { trackId: 'california interior', track: 'Auto Club Speedway', config: 'Interior', corners: 17 },
  { trackId: 'california moto', track: 'Auto Club Speedway', config: 'Moto', corners: 21 },
  { trackId: 'california oval', track: 'Auto Club Speedway', config: 'Oval', corners: 4 },
  { trackId: 'mugello gp', track: 'Autodromo Internazionale del Mugello', config: 'Grand Prix', corners: 15 },
  { trackId: 'mugello short', track: 'Autodromo Internazionale del Mugello', config: 'Short', corners: 7 },
  { trackId: 'imola gp', track: 'Autodromo Internazionale Enzo e Dino Ferrari', config: 'Grand Prix', corners: 17 },
  { trackId: 'imola moto', track: 'Autodromo Internazionale Enzo e Dino Ferrari', config: 'Moto', corners: 19 },
  { trackId: 'monza combinedchicanes', track: 'Autodromo Nazionale Monza', config: 'Combined', corners: 15 },
  { trackId: 'monza historic', track: 'Autodromo Nazionale Monza', config: 'Combined without chicanes', corners: 9 },
  { trackId: 'monza historicsecondchicane', track: 'Autodromo Nazionale Monza', config: 'Combined without first chicane', corners: 11 },
  { trackId: 'monza nochicane', track: 'Autodromo Nazionale Monza', config: 'GP without chicanes', corners: 9 },
  { trackId: 'monza gpsecondchicane', track: 'Autodromo Nazionale Monza', config: 'GP without first chicane', corners: 9 },
  { trackId: 'monza full', track: 'Autodromo Nazionale Monza', config: 'Grand Prix', corners: 11 },
  { trackId: 'monza junior', track: 'Autodromo Nazionale Monza', config: 'Junior', corners: 4 },
  { trackId: 'monza ovalleft', track: 'Autodromo Nazionale Monza', config: 'Oval - Left turning', corners: 4 },
  { trackId: 'monza oval', track: 'Autodromo Nazionale Monza', config: 'Oval - Right turning', corners: 4 },
  { trackId: 'mexicocity ev', track: 'Autódromo Hermanos Rodríguez', config: 'EV Circuit', corners: 19 },
  { trackId: 'mexicocity gp', track: 'Autódromo Hermanos Rodríguez', config: 'Grand Prix', corners: 17 },
  { trackId: 'mexicocity gphistoric', track: 'Autódromo Hermanos Rodríguez', config: 'Grand Prix Historic', corners: 12 },
  { trackId: 'mexicocity national', track: 'Autódromo Hermanos Rodríguez', config: 'National', corners: 15 },
  { trackId: 'mexicocity nationalhistoric', track: 'Autódromo Hermanos Rodríguez', config: 'National Historic', corners: 10 },
  { trackId: 'mexicocity oval', track: 'Autódromo Hermanos Rodríguez', config: 'Oval', corners: 4 },
  { trackId: 'mexicocity ovalstadium', track: 'Autódromo Hermanos Rodríguez', config: 'Oval Stadium', corners: 8 },
  { trackId: 'interlagos gp', track: 'Autódromo José Carlos Pace', config: 'Grand Prix', corners: 15 },
  { trackId: 'interlagos moto', track: 'Autódromo José Carlos Pace', config: 'Moto', corners: 16 },
  { trackId: 'barber 2026', track: 'Barber Motorsports Park', config: 'Default', corners: 16 },
  { trackId: 'barkriver', track: 'Bark River International Raceway', config: 'Default', corners: 11 },
  { trackId: 'brandshatch grandprix', track: 'Brands Hatch Circuit', config: 'Grand Prix', corners: 9 },
  { trackId: 'brandshatch indy', track: 'Brands Hatch Circuit', config: 'Indy', corners: 6 },
  { trackId: 'brandshatch rallycross', track: 'Brands Hatch Circuit', config: 'Rallycross', corners: 6 },
  { trackId: 'bristol dirt 2022', track: 'Bristol Motor Speedway', config: 'Dirt', corners: 4 },
  { trackId: 'bristol dirt', track: 'Bristol Motor Speedway', config: 'Dirt - 2021', corners: 4 },
  { trackId: 'bristol', track: 'Bristol Motor Speedway', config: 'Dual Pit Roads', corners: 4 },
  { trackId: 'bristol fullpit', track: 'Bristol Motor Speedway', config: 'Single Pit Roads', corners: 4 },
  { trackId: 'cadwell club', track: 'Cadwell Park Circuit', config: 'Club', corners: 9 },
  { trackId: 'cadwell full', track: 'Cadwell Park Circuit', config: 'Full', corners: 18 },
  { trackId: 'cadwell moto', track: 'Cadwell Park Circuit', config: 'Moto', corners: 19 },
  { trackId: 'cadwell woodlands', track: 'Cadwell Park Circuit', config: 'Woodlands', corners: 9 },
  { trackId: 'mosport', track: 'Canadian Tire Motorsports Park', config: 'Default', corners: 10 },
  { trackId: 'cedarlake', track: 'Cedar Lake Speedway', config: 'Default', corners: 4 },
  { trackId: 'skidpad', track: 'Centripetal Circuit', config: 'Default', corners: 1 },
  { trackId: null, track: 'Charlotte Motor Speedway', config: 'Dirt Road', corners: 7 },
  { trackId: null, track: 'Charlotte Motor Speedway', config: 'Infield Road Course', corners: 8 },
  { trackId: null, track: 'Charlotte Motor Speedway', config: 'Infield Road Course Long', corners: 13 },
  { trackId: 'charlotte 2025 legendsoval', track: 'Charlotte Motor Speedway', config: 'Legends Oval', corners: 4 },
  { trackId: 'charlotte 2025 legendsrc2025', track: 'Charlotte Motor Speedway', config: 'Legends Road Course 2025', corners: 11 },
  { trackId: 'charlotte 2025 oval', track: 'Charlotte Motor Speedway', config: 'Oval', corners: 4 },
  { trackId: 'charlotte 2025 rallycrosslong', track: 'Charlotte Motor Speedway', config: 'Rallyx', corners: 7 },
  { trackId: 'charlotte 2025 roval2019', track: 'Charlotte Motor Speedway', config: 'Roval 2019', corners: 17 },
  { trackId: 'charlotte 2025 roval2025', track: 'Charlotte Motor Speedway', config: 'Roval 2025', corners: 17 },
  { trackId: 'charlotte 2025 rovalnochicanes', track: 'Charlotte Motor Speedway', config: 'Roval No Chicanes', corners: 17 },
  { trackId: 'chicago 2023', track: 'Chicago Street Course', config: '2023 Cup', corners: 12 },
  { trackId: 'chicago', track: 'Chicago Street Course', config: 'Prototype', corners: 12 },
  { trackId: 'chicagoland', track: 'Chicagoland Speedway', config: 'Default', corners: 4 },
  { trackId: 'chilibowl', track: 'Chili Bowl', config: 'Default', corners: 4 },
  { trackId: 'barcelona club', track: 'Circuit de Barcelona Catalunya', config: 'Club', corners: 6 },
  { trackId: 'barcelona gp', track: 'Circuit de Barcelona Catalunya', config: 'Grand Prix', corners: 16 },
  { trackId: 'barcelona historic', track: 'Circuit de Barcelona Catalunya', config: 'Historic', corners: 13 },
  { trackId: 'barcelona moto', track: 'Circuit de Barcelona Catalunya', config: 'Moto', corners: 11 },
  { trackId: 'barcelona national', track: 'Circuit de Barcelona Catalunya', config: 'National', corners: 11 },
  { trackId: 'barcelona rallycross', track: 'Circuit de Barcelona Catalunya', config: 'Rallycross', corners: 9 },
  { trackId: 'ledenon', track: 'Circuit de Lédenon', config: 'Default', corners: 13 },
  { trackId: 'magnycours gp', track: 'Circuit de Nevers Magny-Cours', config: 'Grand Prix', corners: 17 },
  { trackId: 'spa 2024 bike', track: 'Circuit de Spa-Francorchamps', config: 'Bike', corners: 21 },
  { trackId: 'spa 2024 low', track: 'Circuit de Spa-Francorchamps', config: 'Classic Pits', corners: 21 },
  { trackId: 'spa low', track: 'Circuit de Spa-Francorchamps', config: 'Classic Pits - 2010', corners: 21 },
  { trackId: 'spa 2024 combined', track: 'Circuit de Spa-Francorchamps', config: 'Endurance', corners: 21 },
  { trackId: 'spa combined', track: 'Circuit de Spa-Francorchamps', config: 'Endurance - 2010', corners: 21 },
  { trackId: 'spa 2024 up', track: 'Circuit de Spa-Francorchamps', config: 'Grand Prix Pits', corners: 21 },
  { trackId: 'spa up', track: 'Circuit de Spa-Francorchamps', config: 'Grand Prix Pits - 2010', corners: 21 },
  { trackId: 'lemans full', track: 'Circuit des 24 Heures du Mans', config: '24 Heures du Mans', corners: 38 },
  { trackId: 'lemans nochicane', track: 'Circuit des 24 Heures du Mans', config: 'Historic', corners: 32 },
  { trackId: 'montreal', track: 'Circuit Gilles Villeneuve', config: 'Default', corners: 13 },
  { trackId: 'cota east', track: 'Circuit of the Americas', config: 'East', corners: 6 },
  { trackId: 'cota gp', track: 'Circuit of the Americas', config: 'Grand Prix', corners: 16 },
  { trackId: null, track: 'Circuit of the Americas', config: 'NASCAR West', corners: 15 },
  { trackId: 'cota west', track: 'Circuit of the Americas', config: 'West', corners: 16 },
  { trackId: 'zandvoort chicane', track: 'Circuit Park Zandvoort', config: 'Chicane - 2009', corners: 14 },
  { trackId: 'zandvoort club', track: 'Circuit Park Zandvoort', config: 'Club - 2009', corners: 7 },
  { trackId: 'zandvoort grandprix', track: 'Circuit Park Zandvoort', config: 'Grand Prix - 2009', corners: 13 },
  { trackId: 'zandvoort national', track: 'Circuit Park Zandvoort', config: 'Nationaal - 2009', corners: 8 },
  { trackId: 'zandvoort oostelijk', track: 'Circuit Park Zandvoort', config: 'Oostelijk - 2009', corners: 6 },
  { trackId: 'zandvoort 2023 gp', track: 'Circuit Zandvoort', config: 'Grand Prix', corners: 14 },
  { trackId: 'zandvoort 2023 gpchicane', track: 'Circuit Zandvoort', config: 'Grand Prix w/chicane', corners: 14 },
  { trackId: 'zandvoort 2023 nationaal', track: 'Circuit Zandvoort', config: 'Nationaal', corners: 8 },
  { trackId: 'zandvoort 2023 ostelijk', track: 'Circuit Zandvoort', config: 'Oostelijk', corners: 6 },
  { trackId: 'zolder alt', track: 'Circuit Zolder', config: 'Alternate', corners: 10 },
  { trackId: 'zolder gp', track: 'Circuit Zolder', config: 'Grand Prix', corners: 10 },
  { trackId: 'jerez gp', track: 'Circuito de Jerez - Ángel Nieto', config: 'Grand Prix', corners: 15 },
  { trackId: 'jerez moto', track: 'Circuito de Jerez - Ángel Nieto', config: 'Moto', corners: 13 },
  { trackId: 'navarra speedlong', track: 'Circuito de Navarra', config: 'Speed Circuit', corners: 15 },
  { trackId: 'navarra speedmedium', track: 'Circuito de Navarra', config: 'Speed Circuit - Medium', corners: 8 },
  { trackId: 'navarra speedshort', track: 'Circuito de Navarra', config: 'Speed Circuit - Short', corners: 5 },
  { trackId: 'concordhalf', track: 'Concord Speedway', config: 'Default', corners: 5 },
  { trackId: 'crandon', track: 'Crandon International Raceway', config: 'Full', corners: 8 },
  { trackId: 'crandon short', track: 'Crandon International Raceway', config: 'Short', corners: 4 },
  { trackId: 'darlington', track: 'Darlington Raceway', config: 'Default', corners: 4 },
  { trackId: 'daytona 2011 bike', track: 'Daytona International Speedway', config: 'Moto', corners: 12 },
  { trackId: 'daytona bike', track: 'Daytona International Speedway', config: 'Moto - 2008', corners: 12 },
  { trackId: 'daytona 2011 roadnascar2020', track: 'Daytona International Speedway', config: 'NASCAR Road', corners: 11 },
  { trackId: 'daytona 2011 oval', track: 'Daytona International Speedway', config: 'Oval', corners: 4 },
  { trackId: 'daytona oval', track: 'Daytona International Speedway', config: 'Oval - 2008', corners: 4 },
  { trackId: 'daytona 2011 road', track: 'Daytona International Speedway', config: 'Road Course', corners: 11 },
  { trackId: 'daytona road', track: 'Daytona International Speedway', config: 'Road Course - 2008', corners: 11 },
  { trackId: 'daytona 2011 short', track: 'Daytona International Speedway', config: 'Short', corners: 5 },
  { trackId: 'daytona short', track: 'Daytona International Speedway', config: 'Short - 2008', corners: 5 },
  { trackId: 'daytona rallycross long nojoker', track: 'Daytona Rallycross and Dirt Road', config: 'Dirt Road Long', corners: 9 },
  { trackId: 'daytona rallycross short nojoker', track: 'Daytona Rallycross and Dirt Road', config: 'Dirt Road Short', corners: 8 },
  { trackId: 'daytona rallycross long', track: 'Daytona Rallycross and Dirt Road', config: 'Rallycross Long', corners: 9 },
  { trackId: 'daytona rallycross short', track: 'Daytona Rallycross and Dirt Road', config: 'Rallycross Short', corners: 8 },
  { trackId: 'belleisle', track: 'Detroit Grand Prix at Belle Isle', config: 'Belle Isle', corners: 14 },
  { trackId: 'donington gp', track: 'Donington Park Racing Circuit', config: 'Grand Prix', corners: 12 },
  { trackId: 'donington national', track: 'Donington Park Racing Circuit', config: 'National', corners: 10 },
  { trackId: 'dover', track: 'Dover Motor Speedway', config: 'Default', corners: 4 },
  { trackId: 'atlanta legendsoval', track: 'EchoPark Speedway (Atlanta)', config: 'Legends Oval - 2008', corners: 4 },
  { trackId: 'atlanta 2022 oval', track: 'EchoPark Speedway (Atlanta)', config: 'Oval', corners: 4 },
  { trackId: 'atlanta quadoval', track: 'EchoPark Speedway (Atlanta)', config: 'Oval - 2008', corners: 4 },
  { trackId: 'atlanta rallycross long', track: 'EchoPark Speedway (Atlanta)', config: 'Rallycross Long', corners: 8 },
  { trackId: 'atlanta rallycross short', track: 'EchoPark Speedway (Atlanta)', config: 'Rallycross Short', corners: 8 },
  { trackId: 'atlanta roadcourse', track: 'EchoPark Speedway (Atlanta)', config: 'Road - 2008', corners: 9 },
  { trackId: 'eldora', track: 'Eldora Speedway', config: 'Default', corners: 4 },
  { trackId: 'fairbury', track: 'Fairbury Speedway', config: 'Default', corners: 4 },
  { trackId: 'pevely', track: 'Federated Auto Parts Raceway at I-55', config: 'Default', corners: 4 },
  { trackId: 'wildhorse', track: 'Firebird Motorsports Park', config: 'Default', corners: 5 },
  { trackId: 'fiveflags', track: 'Five Flags Speedway', config: 'Default', corners: 4 },
  { trackId: 'fuji gp', track: 'Fuji International Speedway', config: 'Grand Prix', corners: 16 },
  { trackId: 'fuji nochicane', track: 'Fuji International Speedway', config: 'No Chicane', corners: 16 },
  { trackId: 'hickory', track: 'Hickory Motor Speedway', config: 'Default', corners: 4 },
  { trackId: 'hockenheim gp', track: 'Hockenheimring Baden-Württemberg', config: 'Grand Prix', corners: 16 },
  { trackId: 'hockenheim nationala', track: 'Hockenheimring Baden-Württemberg', config: 'National A', corners: 15 },
  { trackId: 'hockenheim nationalb', track: 'Hockenheimring Baden-Württemberg', config: 'National B', corners: 16 },
  { trackId: 'hockenheim outer', track: 'Hockenheimring Baden-Württemberg', config: 'Outer', corners: 12 },
  { trackId: 'hockenheim pec peceast', track: 'Hockenheimring Baden-Württemberg', config: 'Porsche Experience Center - East', corners: 10 },
  { trackId: 'hockenheim pec pechandling', track: 'Hockenheimring Baden-Württemberg', config: 'Porsche Experience Center - Handling', corners: 21 },
  { trackId: 'hockenheim pec pecouter', track: 'Hockenheimring Baden-Württemberg', config: 'Porsche Experience Center - Outer', corners: 8 },
  { trackId: 'hockenheim pec pecwest', track: 'Hockenheimring Baden-Württemberg', config: 'Porsche Experience Center - West', corners: 7 },
  { trackId: 'hockenheim shorta', track: 'Hockenheimring Baden-Württemberg', config: 'Short A', corners: 13 },
  { trackId: 'hockenheim shortb', track: 'Hockenheimring Baden-Württemberg', config: 'Short B', corners: 14 },
  { trackId: 'homestead ovalindy', track: 'Homestead Miami Speedway', config: 'Open Wheel Oval', corners: 4 },
  { trackId: 'homestead oval', track: 'Homestead Miami Speedway', config: 'Oval', corners: 4 },
  { trackId: 'homestead roada', track: 'Homestead Miami Speedway', config: 'Road Course A', corners: 9 },
  { trackId: 'homestead roadb', track: 'Homestead Miami Speedway', config: 'Road Course B', corners: 10 },
  { trackId: 'hungaroring', track: 'Hungaroring', config: 'Default', corners: 14 },
  { trackId: 'husets', track: 'Huset\'s Speedway', config: 'Default', corners: 4 },
  { trackId: 'indianapolis motogp', track: 'Indianapolis Motor Speedway', config: 'Bike - 2009', corners: 16 },
  { trackId: 'indianapolis 2022 ovalnascar', track: 'Indianapolis Motor Speedway', config: 'NASCAR Oval', corners: 4 },
  { trackId: 'indianapolis oval', track: 'Indianapolis Motor Speedway', config: 'NASCAR Oval - 2009', corners: 4 },
  { trackId: 'indianapolis 2022 oval', track: 'Indianapolis Motor Speedway', config: 'Open Wheel Oval', corners: 4 },
  { trackId: 'indianapolis ovalindypit', track: 'Indianapolis Motor Speedway', config: 'Open Wheel Oval - 2009', corners: 4 },
  { trackId: 'indianapolis 2022 road', track: 'Indianapolis Motor Speedway', config: 'Road Course', corners: 14 },
  { trackId: 'indianapolis road', track: 'Indianapolis Motor Speedway', config: 'Road Course - 2009', corners: 13 },
  { trackId: 'iowa inflegends', track: 'Iowa Speedway', config: 'Infield Legends - 2011', corners: 4 },
  { trackId: 'iowa legends', track: 'Iowa Speedway', config: 'Legends - 2011', corners: 4 },
  { trackId: 'iowa 2025 oval', track: 'Iowa Speedway', config: 'Oval', corners: 4 },
  { trackId: 'iowa rallycross', track: 'Iowa Speedway', config: 'Rallycross - 2017', corners: 8 },
  { trackId: 'iowa road', track: 'Iowa Speedway', config: 'Road Course - 2011', corners: 8 },
  { trackId: 'iowa oval', track: 'Iowa Speedway - Oval - 2011', config: 'Oval - 2011', corners: 4 },
  { trackId: 'iracingss', track: 'iRacing Superspeedway', config: 'Default', corners: 4 },
  { trackId: 'irwindale figureeight', track: 'Irwindale Speedway', config: 'Figure Eight', corners: 4 },
  { trackId: 'irwindale figureeightjump', track: 'Irwindale Speedway', config: 'Figure Eight Jump', corners: 4 },
  { trackId: 'irwindale inner', track: 'Irwindale Speedway', config: 'Inner', corners: 4 },
  { trackId: 'irwindale outer', track: 'Irwindale Speedway', config: 'Outer', corners: 4 },
  { trackId: 'irwindale outerinner', track: 'Irwindale Speedway', config: 'Outer - Inner', corners: 4 },
  { trackId: 'kansas short', track: 'Kansas Speedway', config: 'Infield Road Course', corners: 5 },
  { trackId: 'kansas oval', track: 'Kansas Speedway', config: 'Oval', corners: 4 },
  { trackId: 'kansas full', track: 'Kansas Speedway', config: 'Road Course', corners: 6 },
  { trackId: 'kentucky 2020 oval', track: 'Kentucky Speedway', config: 'Oval', corners: 4 },
  { trackId: 'kern oval', track: 'Kevin Harvick\'s Kern Raceway', config: 'Asphalt Track', corners: 4 },
  { trackId: 'kern dirtmini', track: 'Kevin Harvick\'s Kern Raceway', config: 'Dirt Mini Oval', corners: 4 },
  { trackId: 'kern dirt', track: 'Kevin Harvick\'s Kern Raceway', config: 'Dirt Track', corners: 4 },
  { trackId: 'kern legends', track: 'Kevin Harvick\'s Kern Raceway', config: 'Legends', corners: 4 },
  { trackId: 'knockhill international', track: 'Knockhill Racing Circuit', config: 'International', corners: 9 },
  { trackId: 'knockhill internationalrev', track: 'Knockhill Racing Circuit', config: 'International Reverse', corners: 9 },
  { trackId: 'knockhill national', track: 'Knockhill Racing Circuit', config: 'National', corners: 10 },
  { trackId: 'knockhill nationalrev', track: 'Knockhill Racing Circuit', config: 'National Reverse', corners: 10 },
  { trackId: 'knockhill rallycross', track: 'Knockhill Racing Circuit', config: 'Rallycross', corners: 6 },
  { trackId: 'knockhill trioval', track: 'Knockhill Racing Circuit', config: 'Tri-Oval', corners: 3 },
  { trackId: 'knoxville', track: 'Knoxville Raceway', config: 'Default', corners: 4 },
  { trackId: 'kokomo', track: 'Kokomo Speedway', config: 'Tires in', corners: 4 },
  { trackId: 'kokomo tiresout', track: 'Kokomo Speedway', config: 'Tires out', corners: 4 },
  { trackId: 'lacoliseum', track: 'LA Coliseum Raceway', config: 'Default', corners: 4 },
  { trackId: 'langley', track: 'Langley Speedway', config: 'Default', corners: 4 },
  { trackId: 'lanier', track: 'Lanier National Speedway', config: 'Asphalt', corners: 4 },
  { trackId: 'lanier dirt', track: 'Lanier National Speedway', config: 'Dirt', corners: 4 },
  { trackId: 'vegas inflegends', track: 'Las Vegas Motor Speedway', config: 'Infield Legends Oval', corners: 4 },
  { trackId: 'vegas legends', track: 'Las Vegas Motor Speedway', config: 'Legends Oval', corners: 4 },
  { trackId: 'vegas oval', track: 'Las Vegas Motor Speedway', config: 'Oval', corners: 4 },
  { trackId: 'vegas roadcombined', track: 'Las Vegas Motor Speedway', config: 'Road Course Combined', corners: 11 },
  { trackId: 'vegas roadlong', track: 'Las Vegas Motor Speedway', config: 'Road Course Long', corners: 10 },
  { trackId: 'vegas roadshort', track: 'Las Vegas Motor Speedway', config: 'Road Course Short', corners: 6 },
  { trackId: 'lernerville', track: 'Lernerville Speedway', config: 'Default', corners: 4 },
  { trackId: 'limaland', track: 'Limaland Motorsports Park', config: 'Default', corners: 4 },
  { trackId: 'limerock 2019 chicanes', track: 'Lime Rock Park', config: 'Chicanes', corners: 11 },
  { trackId: 'limerock 2019 classic', track: 'Lime Rock Park', config: 'Classic', corners: 7 },
  { trackId: 'limerock 2019 gp', track: 'Lime Rock Park', config: 'Grand Prix', corners: 9 },
  { trackId: 'limerock 2019 school', track: 'Lime Rock Park', config: 'School', corners: 7 },
  { trackId: 'limerock 2019 chicanewestb', track: 'Lime Rock Park', config: 'West Bend Chicane', corners: 7 },
  { trackId: 'lincoln', track: 'Lincoln Speedway', config: 'Default', corners: 4 },
  { trackId: 'longbeach', track: 'Long Beach Street Circuit', config: 'Default', corners: 11 },
  { trackId: 'irp', track: 'Lucas Oil Indianapolis Raceway Park', config: 'Oval', corners: 4 },
  { trackId: 'irp rallycross', track: 'Lucas Oil Indianapolis Raceway Park', config: 'Rallycross', corners: 5 },
  { trackId: 'wheatland', track: 'Lucas Oil Speedway', config: 'Dirt Oval', corners: 4 },
  { trackId: null, track: 'Lucas Oil Speedway', config: 'Dirt Road', corners: 9 },
  { trackId: 'lankebanen club', track: 'Lånkebanen (Hell RX)', config: 'Club', corners: 9 },
  { trackId: 'lankebanen hellrx', track: 'Lånkebanen (Hell RX)', config: 'Hell Rallycross', corners: 7 },
  { trackId: 'lankebanen rallyshort', track: 'Lånkebanen (Hell RX)', config: 'Rallycross Short', corners: 8 },
  { trackId: 'lankebanen road roadlong', track: 'Lånkebanen (Hell RX)', config: 'Road Long', corners: 6 },
  { trackId: 'lankebanen road roadshort', track: 'Lånkebanen (Hell RX)', config: 'Road Short', corners: 8 },
  { trackId: 'martinsville', track: 'Martinsville Speedway', config: 'Default', corners: 4 },
  { trackId: 'miami exmarinaloop', track: 'Miami International Autodrome', config: 'Extended Marina Loop', corners: 19 },
  { trackId: 'miami extendedmialoop', track: 'Miami International Autodrome', config: 'Extended MIA Loop', corners: 17 },
  { trackId: 'miami gp', track: 'Miami International Autodrome', config: 'Grand Prix', corners: 17 },
  { trackId: 'miami marinaloop', track: 'Miami International Autodrome', config: 'Marina Loop', corners: 17 },
  { trackId: 'miami mialoop', track: 'Miami International Autodrome', config: 'MIA Loop', corners: 17 },
  { trackId: null, track: 'Mid-Ohio Sports Car Course', config: 'Alt Oval', corners: 5 },
  { trackId: null, track: 'Mid-Ohio Sports Car Course', config: 'Chicane', corners: 15 },
  { trackId: null, track: 'Mid-Ohio Sports Car Course', config: 'Full Course', corners: 13 },
  { trackId: null, track: 'Mid-Ohio Sports Car Course', config: 'Oval', corners: 4 },
  { trackId: null, track: 'Mid-Ohio Sports Car Course', config: 'Short', corners: 12 },
  { trackId: 'millbridge', track: 'Millbridge Speedway', config: 'Default', corners: 4 },
  { trackId: 'misano club', track: 'Misano World Circuit Marco Simoncelli', config: 'Club', corners: 8 },
  { trackId: 'misano gp', track: 'Misano World Circuit Marco Simoncelli', config: 'Grand Prix', corners: 16 },
  { trackId: 'misano gp2007', track: 'Misano World Circuit Marco Simoncelli', config: 'Grand Prix - 2007', corners: 15 },
  { trackId: null, track: 'Misano World Circuit Marco Simoncelli', config: 'Grand Prix - Historic Reverse', corners: 11 },
  { trackId: 'misano truck', track: 'Misano World Circuit Marco Simoncelli', config: 'Truck', corners: 16 },
  { trackId: 'twinring east', track: 'Mobility Resort Motegi', config: 'East', corners: 11 },
  { trackId: 'twinring fullrc', track: 'Mobility Resort Motegi', config: 'Grand Prix', corners: 14 },
  { trackId: 'twinring oval', track: 'Mobility Resort Motegi', config: 'Oval', corners: 2 },
  { trackId: 'twinring west', track: 'Mobility Resort Motegi', config: 'West', corners: 6 },
  { trackId: 'aragon gp', track: 'MotorLand Aragón', config: 'Grand Prix', corners: 18 },
  { trackId: 'aragon moto', track: 'MotorLand Aragón', config: 'Motorcycle Grand Prix', corners: 16 },
  { trackId: 'aragon nationalmoto', track: 'MotorLand Aragón', config: 'Motorcycle National', corners: 12 },
  { trackId: 'aragon national', track: 'MotorLand Aragón', config: 'National', corners: 13 },
  { trackId: 'aragon outer', track: 'MotorLand Aragón', config: 'Outer', corners: 13 },
  { trackId: 'aragon tc', track: 'MotorLand Aragón', config: 'Touring Car', corners: 18 },
  { trackId: 'aragon west', track: 'MotorLand Aragón', config: 'West', corners: 10 },
  { trackId: 'oschersleben alt', track: 'Motorsport Arena Oschersleben', config: 'Alternate', corners: 14 },
  { trackId: 'oschersleben bcourse', track: 'Motorsport Arena Oschersleben', config: 'B Course', corners: 8 },
  { trackId: 'oschersleben ccourse', track: 'Motorsport Arena Oschersleben', config: 'C Course', corners: 6 },
  { trackId: 'oschersleben gp', track: 'Motorsport Arena Oschersleben', config: 'Grand Prix', corners: 14 },
  { trackId: 'bathurst', track: 'Mount Panorama Circuit', config: 'Default', corners: 23 },
  { trackId: 'mtwashington reverse', track: 'Mount Washington Hillclimb', config: 'Descent', corners: 138 },
  { trackId: 'mtwashington climb', track: 'Mount Washington Hillclimb', config: 'Hillclimb', corners: 138 },
  { trackId: 'myrtlebeach', track: 'Myrtle Beach Speedway', config: 'Default', corners: 4 },
  { trackId: 'nashville mini', track: 'Nashville Fairgrounds Speedway', config: 'Mini', corners: 4 },
  { trackId: 'nashville oval', track: 'Nashville Fairgrounds Speedway', config: 'Oval', corners: 4 },
  { trackId: 'nashvilless', track: 'Nashville Superspeedway', config: 'Default', corners: 4 },
  { trackId: 'newhampshire legends', track: 'New Hampshire Motor Speedway', config: 'Legends', corners: 4 },
  { trackId: 'newhampshire oval', track: 'New Hampshire Motor Speedway', config: 'Oval', corners: 4 },
  { trackId: 'newhampshire chicane', track: 'New Hampshire Motor Speedway', config: 'Road Course', corners: 14 },
  { trackId: 'newhampshire northoval', track: 'New Hampshire Motor Speedway', config: 'Road Course with North Oval', corners: 13 },
  { trackId: 'newhampshire southoval', track: 'New Hampshire Motor Speedway', config: 'Road Course with South Oval', corners: 13 },
  { trackId: 'newjersey full', track: 'New Jersey Motorsports Park', config: 'Thunderbolt', corners: 14 },
  { trackId: 'newjersey chicane', track: 'New Jersey Motorsports Park', config: 'Thunderbolt w/both chicanes', corners: 18 },
  { trackId: 'newjersey firstchicane', track: 'New Jersey Motorsports Park', config: 'Thunderbolt w/first chicane', corners: 16 },
  { trackId: 'newjersey secondchicane', track: 'New Jersey Motorsports Park', config: 'Thunderbolt w/second chicane', corners: 16 },
  { trackId: 'newsmyrna', track: 'New Smyrna Speedway', config: 'Default', corners: 4 },
  { trackId: 'northwilkesboro 2025', track: 'North Wilkesboro Speedway', config: 'Oval', corners: 4 },
  { trackId: 'northwilkesboro', track: 'North Wilkesboro Speedway', config: 'Oval - 1987', corners: 4 },
  { trackId: 'nurburgring combined', track: 'Nürburgring Combined', config: 'Gesamtstrecke 24h', corners: 170 },
  { trackId: 'nurburgring combinedlong', track: 'Nürburgring Combined', config: 'Gesamtstrecke Long', corners: 169 },
  { trackId: 'nurburgring combinedshorta', track: 'Nürburgring Combined', config: 'Gesamtstrecke Short w/out Arena', corners: 164 },
  { trackId: 'nurburgring combinedshortb', track: 'Nürburgring Combined', config: 'Gesamtstrecke VLN', corners: 165 },
  { trackId: 'nurburgring gpnochicane', track: 'Nürburgring Grand-Prix-Strecke', config: 'BES/WEC', corners: 16 },
  { trackId: 'nurburgring gp', track: 'Nürburgring Grand-Prix-Strecke', config: 'Grand Prix', corners: 16 },
  { trackId: 'nurburgring gpshort', track: 'Nürburgring Grand-Prix-Strecke', config: 'Grand Prix w/out Arena', corners: 12 },
  { trackId: null, track: 'Nürburgring Grand-Prix-Strecke', config: 'Kurzanbindung w/out Arena', corners: 9 },
  { trackId: null, track: 'Nürburgring Grand-Prix-Strecke', config: 'Müllenbachschleife', corners: 7 },
  { trackId: null, track: 'Nürburgring Grand-Prix-Strecke', config: 'Sprintstrecke', corners: 11 },
  { trackId: 'nurburgring nordschleife', track: 'Nürburgring Nordschleife', config: 'Industriefahrten', corners: 154 },
  { trackId: 'nurburgring nordschleifetourist', track: 'Nürburgring Nordschleife', config: 'Touristenfahrten', corners: 154 },
  { trackId: 'okayama full', track: 'Okayama International Circuit', config: 'Full Course', corners: 11 },
  { trackId: 'okayama short', track: 'Okayama International Circuit', config: 'Short', corners: 7 },
  { trackId: 'oran gp', track: 'Oran Park Raceway', config: 'Grand Prix', corners: 12 },
  { trackId: 'oran moto', track: 'Oran Park Raceway', config: 'Moto', corners: 11 },
  { trackId: 'oran north', track: 'Oran Park Raceway', config: 'North', corners: 6 },
  { trackId: 'oran northa', track: 'Oran Park Raceway', config: 'North A', corners: 10 },
  { trackId: 'oran northb', track: 'Oran Park Raceway', config: 'North B', corners: 10 },
  { trackId: 'oran south', track: 'Oran Park Raceway', config: 'South', corners: 7 },
  { trackId: 'oswego dirt', track: 'Oswego Speedway', config: 'Dirt', corners: 4 },
  { trackId: 'oswego mini', track: 'Oswego Speedway', config: 'Mini Oval', corners: 4 },
  { trackId: 'oswego oval', track: 'Oswego Speedway', config: 'Oval', corners: 4 },
  { trackId: 'oulton fosters', track: 'Oulton Park Circuit', config: 'Fosters', corners: 6 },
  { trackId: 'oulton fosterswithhislop', track: 'Oulton Park Circuit', config: 'Fosters w/Hislop', corners: 6 },
  { trackId: 'oulton international', track: 'Oulton Park Circuit', config: 'International', corners: 17 },
  { trackId: 'oulton intnochicane', track: 'Oulton Park Circuit', config: 'Intl w/no Chicanes', corners: 12 },
  { trackId: 'oulton intbrittens', track: 'Oulton Park Circuit', config: 'Intl w/out Brittens', corners: 14 },
  { trackId: 'oulton inthislop', track: 'Oulton Park Circuit', config: 'Intl w/out Hislop', corners: 14 },
  { trackId: 'oulton island', track: 'Oulton Park Circuit', config: 'Island', corners: 7 },
  { trackId: 'oulton islandhistoric', track: 'Oulton Park Circuit', config: 'Island Historic', corners: 7 },
  { trackId: 'oxford oval', track: 'Oxford Plains Speedway', config: 'Default', corners: 4 },
  { trackId: 'phillipisland', track: 'Phillip Island Circuit', config: 'Default', corners: 12 },
  { trackId: 'phoenix 2021 oval', track: 'Phoenix Raceway', config: 'Oval', corners: 4 },
  { trackId: 'phoenix 2021 ovalopen', track: 'Phoenix Raceway', config: 'Oval w/open dogleg', corners: 4 },
  { trackId: 'pocono 2016', track: 'Pocono Raceway', config: 'Default', corners: 3 },
  { trackId: 'portroyal', track: 'Port Royal Speedway', config: 'Default', corners: 4 },
  { trackId: 'portland full', track: 'Portland International Raceway', config: 'Full Circuit', corners: 12 },
  { trackId: 'portland nochicane', track: 'Portland International Raceway', config: 'No Chicane', corners: 9 },
  { trackId: null, track: 'Qualcomm Circuit (Naval Base Coronado)', config: 'Default', corners: 16 },
  { trackId: 'spielberg gp', track: 'Red Bull Ring', config: 'Grand Prix', corners: 9 },
  { trackId: 'spielberg national', track: 'Red Bull Ring', config: 'National', corners: 6 },
  { trackId: 'spielberg north', track: 'Red Bull Ring', config: 'North', corners: 5 },
  { trackId: 'richmond 2025', track: 'Richmond Raceway', config: 'Default', corners: 4 },
  { trackId: 'roadamerica 2026 bend', track: 'Road America', config: 'Bend', corners: 14 },
  { trackId: 'roadamerica 2026 full', track: 'Road America', config: 'Full Course', corners: 14 },
  { trackId: null, track: 'Road America', config: 'Short East', corners: 6 },
  { trackId: null, track: 'Road America', config: 'Short West', corners: 10 },
  { trackId: 'roadatlanta club', track: 'Road Atlanta', config: 'Club', corners: 14 },
  { trackId: 'roadatlanta full', track: 'Road Atlanta', config: 'Full Course', corners: 12 },
  { trackId: 'roadatlanta short', track: 'Road Atlanta', config: 'Short', corners: 10 },
  { trackId: 'rockingham infroad', track: 'Rockingham Speedway', config: 'Infield Road Course', corners: 6 },
  { trackId: 'rockingham 2025 oval', track: 'Rockingham Speedway', config: 'Oval', corners: 4 },
  { trackId: 'rockingham oval', track: 'Rockingham Speedway', config: 'Oval - 2012', corners: 4 },
  { trackId: 'rockingham road', track: 'Rockingham Speedway', config: 'Road Course', corners: 6 },
  { trackId: 'rockingham shortroad', track: 'Rockingham Speedway', config: 'Short Road Course', corners: 6 },
  { trackId: 'rudskogen', track: 'Rudskogen Motorsenter', config: 'Default', corners: 14 },
  { trackId: 'sachsenring', track: 'Sachsenring', config: 'Default', corners: 13 },
  { trackId: 'sandown', track: 'Sandown International Motor Raceway', config: 'Default', corners: 13 },
  { trackId: 'sebring club', track: 'Sebring International Raceway', config: 'Club', corners: 11 },
  { trackId: 'sebring international', track: 'Sebring International Raceway', config: 'International', corners: 17 },
  { trackId: 'sebring modified', track: 'Sebring International Raceway', config: 'Modified', corners: 9 },
  { trackId: 'thebend east', track: 'Shell V-Power Motorsport Park at The Bend', config: 'East Circuit', corners: 22 },
  { trackId: 'thebend gt', track: 'Shell V-Power Motorsport Park at The Bend', config: 'GT Circuit', corners: 35 },
  { trackId: 'thebend international', track: 'Shell V-Power Motorsport Park at The Bend', config: 'International Circuit', corners: 18 },
  { trackId: 'thebend southwest', track: 'Shell V-Power Motorsport Park at The Bend', config: 'South West Circuit', corners: 7 },
  { trackId: 'thebend sprint', track: 'Shell V-Power Motorsport Park at The Bend', config: 'Sprint Circuit', corners: 11 },
  { trackId: 'thebend west', track: 'Shell V-Power Motorsport Park at The Bend', config: 'West Circuit', corners: 12 },
  { trackId: 'thebend westplus', track: 'Shell V-Power Motorsport Park at The Bend', config: 'West Plus Circuit', corners: 17 },
  { trackId: 'silverstone 2019 gp', track: 'Silverstone Circuit', config: 'Grand Prix', corners: 18 },
  { trackId: 'silverstone 2019 international', track: 'Silverstone Circuit', config: 'International', corners: 9 },
  { trackId: 'silverstone 2019 national', track: 'Silverstone Circuit', config: 'National', corners: 6 },
  { trackId: 'slinger figure8', track: 'Slinger Speedway', config: 'Figure 8', corners: 4 },
  { trackId: 'slinger oval', track: 'Slinger Speedway', config: 'Oval', corners: 4 },
  { trackId: 'snetterton 100', track: 'Snetterton Circuit', config: '100', corners: 6 },
  { trackId: 'snetterton 200', track: 'Snetterton Circuit', config: '200', corners: 8 },
  { trackId: 'snetterton 300', track: 'Snetterton Circuit', config: '300', corners: 13 },
  { trackId: 'sonoma 2025 nascarlong', track: 'Sonoma Raceway', config: 'Cup Long', corners: 12 },
  { trackId: 'sonoma 2025 nascarshort', track: 'Sonoma Raceway', config: 'Cup Short', corners: 10 },
  { trackId: 'sonoma 2025 irl05', track: 'Sonoma Raceway', config: 'Indycar 2005-2007', corners: 12 },
  { trackId: 'sonoma 2025 irl08', track: 'Sonoma Raceway', config: 'Indycar 2008-2011', corners: 12 },
  { trackId: 'sonoma 2025 irl12', track: 'Sonoma Raceway', config: 'Indycar 2012-2018', corners: 12 },
  { trackId: null, track: 'Sonoma Raceway', config: 'Oval', corners: 2 },
  { trackId: 'sonoma rallycross', track: 'Sonoma Raceway', config: 'Rallycross', corners: 5 },
  { trackId: null, track: 'Sonoma Raceway', config: 'Short', corners: 12 },
  { trackId: null, track: 'Sonoma Raceway', config: 'Sportscar', corners: 12 },
  { trackId: null, track: 'Sonoma Raceway', config: 'Sportscar Alt', corners: 12 },
  { trackId: 'southboston', track: 'South Boston Speedway', config: 'Default', corners: 4 },
  { trackId: 'southernnational', track: 'Southern National Motorsports Park', config: 'Default', corners: 4 },
  { trackId: null, track: 'St. Petersburg Grand Prix', config: 'Grand Prix', corners: 14 },
  { trackId: 'stafford oval', track: 'Stafford Motor Speedway', config: 'Full Course', corners: 4 },
  { trackId: 'summit jefferson', track: 'Summit Point Raceway', config: 'Jefferson Circuit', corners: 7 },
  { trackId: 'summit jefferson rev', track: 'Summit Point Raceway', config: 'Jefferson Reverse', corners: 7 },
  { trackId: 'summit summit raceway school', track: 'Summit Point Raceway', config: 'School', corners: 10 },
  { trackId: 'summit summit short', track: 'Summit Point Raceway', config: 'Short', corners: 7 },
  { trackId: 'summit summit raceway', track: 'Summit Point Raceway', config: 'Summit Point Raceway', corners: 10 },
  { trackId: 'suzuka east', track: 'Suzuka International Racing Course', config: 'East', corners: 7 },
  { trackId: 'suzuka grandprix', track: 'Suzuka International Racing Course', config: 'Grand Prix', corners: 17 },
  { trackId: 'suzuka moto', track: 'Suzuka International Racing Course', config: 'Moto', corners: 19 },
  { trackId: 'suzuka west', track: 'Suzuka International Racing Course', config: 'West', corners: 9 },
  { trackId: 'suzuka westchicane', track: 'Suzuka International Racing Course', config: 'West w/chicane', corners: 11 },
  { trackId: 'talladega', track: 'Talladega Superspeedway', config: 'Default', corners: 4 },
  { trackId: 'texas 2020 legendsoval', track: 'Texas Motor Speedway', config: 'Legends Oval', corners: 2 },
  { trackId: 'texas 2020 oval', track: 'Texas Motor Speedway', config: 'Oval', corners: 4 },
  { trackId: 'bullring', track: 'The Bullring', config: 'Default', corners: 4 },
  { trackId: 'charlottedirt', track: 'The Dirt Track at Charlotte', config: 'Default', corners: 4 },
  { trackId: null, track: 'The Milwaukee Mile', config: 'Oval', corners: 4 },
  { trackId: null, track: 'The Milwaukee Mile', config: 'Road', corners: 10 },
  { trackId: 'thompson', track: 'Thompson Speedway Motorsports Park', config: 'Oval', corners: 4 },
  { trackId: 'thruxton', track: 'Thruxton Circuit', config: 'Default', corners: 12 },
  { trackId: 'tsukuba 1kchicane', track: 'Tsukuba Circuit', config: '1000 Chicane', corners: 13 },
  { trackId: 'tsukuba 1kfull', track: 'Tsukuba Circuit', config: '1000 Full', corners: 10 },
  { trackId: 'tsukuba 1kfullreverse', track: 'Tsukuba Circuit', config: '1000 Full Reverse', corners: 10 },
  { trackId: 'tsukuba 1kouter', track: 'Tsukuba Circuit', config: '1000 Outer', corners: 4 },
  { trackId: 'tsukuba 2kfull', track: 'Tsukuba Circuit', config: '2000 Full', corners: 12 },
  { trackId: 'tsukuba 2kchicane', track: 'Tsukuba Circuit', config: '2000 Moto', corners: 14 },
  { trackId: 'tsukuba 2kshort', track: 'Tsukuba Circuit', config: '2000 Short', corners: 6 },
  { trackId: 'lakeland', track: 'USA International Speedway', config: 'Asphalt', corners: 4 },
  { trackId: 'lakeland dirt', track: 'USA International Speedway', config: 'Dirt', corners: 4 },
  { trackId: 'virginia 2022 full', track: 'Virginia International Raceway', config: 'Full Course', corners: 20 },
  { trackId: 'virginia 2022 grand', track: 'Virginia International Raceway', config: 'Grand Course', corners: 26 },
  { trackId: 'virginia 2022 north', track: 'Virginia International Raceway', config: 'North Course', corners: 20 },
  { trackId: 'virginia 2022 patriot', track: 'Virginia International Raceway', config: 'Patriot Course', corners: 11 },
  { trackId: 'virginia 2022 south', track: 'Virginia International Raceway', config: 'South Course', corners: 8 },
  { trackId: 'volusia', track: 'Volusia Speedway Park', config: 'Default', corners: 4 },
  { trackId: 'watkinsglen 2021 fullcourse', track: 'Watkins Glen International', config: 'Boot', corners: 12 },
  { trackId: 'watkinsglen 2021 classic', track: 'Watkins Glen International', config: 'Classic', corners: 7 },
  { trackId: 'watkinsglen 2021 fullnoloop', track: 'Watkins Glen International', config: 'Classic Boot', corners: 11 },
  { trackId: 'watkinsglen 2021 cupcircuit', track: 'Watkins Glen International', config: 'Cup', corners: 8 },
  { trackId: null, track: 'WeatherTech Raceway at Laguna Seca', config: '2026', corners: 11 },
  { trackId: 'weedsport', track: 'Weedsport Speedway', config: 'Default', corners: 4 },
  { trackId: 'wildwest full', track: 'Wild West Motorsports Park', config: 'Default', corners: 4 },
  { trackId: 'williamsgrove', track: 'Williams Grove Speedway', config: 'Default', corners: 4 },
  { trackId: 'willow', track: 'Willow Springs International Raceway', config: 'Big Willow', corners: 9 },
  { trackId: 'winton club', track: 'Winton Motor Raceway', config: 'Club Circuit', corners: 10 },
  { trackId: 'winton national', track: 'Winton Motor Raceway', config: 'National Circuit', corners: 12 },
  { trackId: 'winton rallycross', track: 'Winton Motor Raceway', config: 'Rallycross', corners: 9 },
  { trackId: 'gateway oval', track: 'World Wide Technology Raceway (Gateway)', config: 'Oval', corners: 5 },
  { trackId: 'gateway road', track: 'World Wide Technology Raceway (Gateway)', config: 'Road Course', corners: 8 },
];

// Fills racingcoach."TracksNumberOfCorners" with TRACK_CORNERS, on the caller's transaction. Runs once,
// when the table is first created or its track_id column becomes text; a layout already there gets its
// track_id and nothing else changes.
export async function seedTrackCorners(client: PoolClient): Promise<void> {
  const column = <K extends keyof TrackCorners>(key: K) => TRACK_CORNERS.map((t) => t[key]);
  await client.query(
    `INSERT INTO racingcoach."TracksNumberOfCorners" (track_id, track_name, config_name, number_of_corners)
     SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::int[])
     ON CONFLICT (lower(track_name), lower(config_name)) DO UPDATE SET track_id = EXCLUDED.track_id`,
    [column('trackId'), column('track'), column('config'), column('corners')]
  );
}

// Appends every layout in racingcoach."TracksNumberOfCorners" to "Tracks", on the caller's transaction.
// Runs once, when Tracks gets its config_name and number_of_corners columns. track_key is the layout's
// track_id and track_name is named like Garage 61's ("Track (Layout)", or just "Track" for "Default").
// A layout whose track_id or name is already in Tracks isn't appended; a track with the same key gets
// its config_name and number_of_corners instead. Layouts without a track_id are left out, as Tracks
// needs a key, and so are iRacing's retired "[Legacy]" tracks (removeLegacyTracks).
export async function appendTrackCorners(client: PoolClient): Promise<void> {
  await client.query(
    `UPDATE racingcoach."Tracks" t
     SET config_name = c.config_name, number_of_corners = c.number_of_corners, updated_at = now()
     FROM racingcoach."TracksNumberOfCorners" c
     WHERE lower(t.track_key) = lower(c.track_id)`
  );
  await client.query(
    `INSERT INTO racingcoach."Tracks" (track_key, track_name, config_name, number_of_corners)
     SELECT c.track_id,
            CASE WHEN lower(c.config_name) = 'default' THEN c.track_name
                 ELSE c.track_name || ' (' || c.config_name || ')' END,
            c.config_name, c.number_of_corners
     FROM racingcoach."TracksNumberOfCorners" c
     WHERE c.track_id IS NOT NULL AND strpos(c.track_name, '[Legacy]') = 0
     ORDER BY c.track_name, c.config_name
     ON CONFLICT DO NOTHING`
  );
}

// Track IDs that TRACK_CORNERS once had wrong, old to new. Databases seeded before the fix keep the old
// one in TracksNumberOfCorners.track_id and Tracks.track_key, as the seed and append run once, so
// renameTrackIds moves them, on the caller's transaction, unless the new key is already taken.
const RENAMED_TRACK_IDS: [from: string, to: string][] = [['wildwest', 'wildwest full']];

export async function renameTrackIds(client: PoolClient): Promise<void> {
  for (const [from, to] of RENAMED_TRACK_IDS) {
    await client.query(
      `UPDATE racingcoach."TracksNumberOfCorners" SET track_id = $2
       WHERE lower(track_id) = lower($1)
         AND NOT EXISTS (SELECT 1 FROM racingcoach."TracksNumberOfCorners" WHERE lower(track_id) = lower($2))`,
      [from, to]
    );
    await client.query(
      `UPDATE racingcoach."Tracks" SET track_key = $2, updated_at = now()
       WHERE lower(track_key) = lower($1)
         AND NOT EXISTS (SELECT 1 FROM racingcoach."Tracks" WHERE lower(track_key) = lower($2))`,
      [from, to]
    );
  }
}

// Tracks whose category the corner count gets wrong, by track key: categorizeTracks runs once, and no page sets a
// category, so fixTrackCategories puts these right at every start, on the caller's transaction. Concord Speedway's
// half mile (concordhalf) is an oval its 5 corners made a Road Course, and Paul Ricard's Grand Prix without the
// Mistral chicane (paulricard gpnochicane) a road course its 4 corners made an Oval
const TRACK_CATEGORY_FIXES: [trackKey: string, category: string][] = [
  ['concordhalf', 'Oval'],
  ['paulricard gpnochicane', 'Road Course'],
];

export async function fixTrackCategories(client: PoolClient): Promise<void> {
  for (const [trackKey, category] of TRACK_CATEGORY_FIXES) {
    await client.query(
      `UPDATE racingcoach."Tracks" SET track_category = $2, updated_at = now()
       WHERE lower(track_key) = lower($1) AND track_category IS DISTINCT FROM $2`,
      [trackKey, category]
    );
  }
}

// Adds the Rallycross Track Type, on the caller's transaction: widens the track_category CHECK to allow it and,
// once (when the CHECK didn't allow it yet), moves every track with "rally" in its name, layout or track ID
// (track_key, iRacing's WeekendInfo.TrackName) to it. Later changes a Coach makes are left alone.
export async function addRallycrossCategory(client: PoolClient): Promise<void> {
  const { rows } = await client.query<{ name: string; def: string }>(
    `SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
     WHERE conrelid = 'racingcoach."Tracks"'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%track_category%'`
  );
  if (rows.some((row) => row.def.includes('Rallycross'))) return;
  for (const row of rows) await client.query(`ALTER TABLE racingcoach."Tracks" DROP CONSTRAINT "${row.name.replace(/"/g, '""')}"`);
  await client.query(
    `ALTER TABLE racingcoach."Tracks" ADD CONSTRAINT "Tracks_track_category_check"
     CHECK (track_category IN ('Dirt', 'Oval', 'Road Course', 'Rallycross'))`
  );
  await client.query(
    `UPDATE racingcoach."Tracks" SET track_category = 'Rallycross', updated_at = now()
     WHERE (track_name ~* 'rally' OR coalesce(config_name, '') ~* 'rally' OR coalesce(track_key, '') ~* 'rally')
       AND track_category IS DISTINCT FROM 'Rallycross'`
  );
}

// Deletes iRacing's retired "[Legacy]" tracks (e.g. "[Legacy] Phoenix Raceway - 2008 (Oval)") from
// racingcoach."Tracks", on the caller's transaction, with their TrackFocusAreas. Tracks that were
// appended before appendTrackCorners skipped them. They stay in TracksNumberOfCorners.
export async function removeLegacyTracks(client: PoolClient): Promise<void> {
  await client.query(`DELETE FROM racingcoach."Tracks" WHERE strpos(track_name, '[Legacy]') > 0`);
}

// Sets every track's track_category in racingcoach."Tracks", on the caller's transaction: "Rallycross" when its
// track_name, config_name or track_key contains "rally" (any case), "Dirt" when its name or layout has "dirt", otherwise "Oval" with 4 corners or
// fewer, otherwise "Road Course" (including tracks whose number_of_corners isn't known). Runs once, when
// Tracks gets its track_category column.
export async function categorizeTracks(client: PoolClient): Promise<void> {
  await client.query(
    `UPDATE racingcoach."Tracks"
     SET track_category = CASE
           WHEN track_name ~* 'rally' OR coalesce(config_name, '') ~* 'rally' OR track_key ~* 'rally' THEN 'Rallycross'
           WHEN track_name ~* 'dirt' OR coalesce(config_name, '') ~* 'dirt' THEN 'Dirt'
           WHEN number_of_corners <= 4 THEN 'Oval'
           ELSE 'Road Course' END,
         updated_at = now()`
  );
}
