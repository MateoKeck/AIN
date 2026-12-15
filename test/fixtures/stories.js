// TEST FIXTURES ONLY (fictional events). The app never loads this file.
// Includes confirmed, developing, and excluded (single weak source)
// stories so the verification logic is visible.
const A = (sourceId, minsAgo, title, summary) => ({ sourceId, minsAgo, title, summary, url: `https://example.com/demo/${sourceId}/${Math.abs(hash(title))}` });

function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return h; }

const RAW = [
  // Confirmed: world
  A('bbc-world', 50, 'Ceasefire agreed between Norland and Eastmark after talks in Geneva', 'Norland and Eastmark agreed a ceasefire on Monday after three days of talks in Geneva mediated by the United Nations. The truce begins at midnight. Both governments said monitors would be deployed along the border.'),
  A('guardian-world', 70, 'Norland and Eastmark agree ceasefire following Geneva talks', 'A ceasefire between Norland and Eastmark was announced after United Nations-mediated negotiations in Geneva. Monitors will be sent to the border region, officials said.'),
  A('nyt-world', 95, 'Geneva Talks Yield Ceasefire Between Norland and Eastmark', 'Diplomats said the ceasefire between Norland and Eastmark will take effect at midnight, with United Nations monitors to be deployed along the disputed border.'),
  A('aljazeera', 120, 'Eastmark, Norland announce truce at Geneva negotiations', 'Eastmark and Norland have announced a truce after talks in Geneva. The United Nations will oversee a monitoring mission at the border.'),
  // Confirmed: business
  A('bbc-business', 40, 'Central bank holds interest rates steady, signals cuts could come in spring', 'The central bank said in a statement that it left its benchmark interest rate unchanged and signalled that rate cuts could begin in the spring if inflation keeps easing. Markets rallied after the announcement.'),
  A('cnbc', 55, 'Central bank holds rates, hints at spring cuts as inflation cools', 'The central bank announced it held its benchmark interest rate and said cuts could start in spring if inflation continues to ease. Stocks rose on the news.'),
  A('npr-business', 80, 'Interest rates unchanged at central bank; officials point to possible spring cuts', 'Officials said interest rates were unchanged and indicated possible cuts in the spring as inflation cools, sending stock markets higher.'),
  // Confirmed: tech (tier 3 + tier 2 corroboration)
  A('techcrunch', 35, 'Orbit Labs unveils open-weight AI model that runs on a laptop', 'Orbit Labs released an open-weight AI model small enough to run on a standard laptop. The company said the model matches larger systems on common benchmarks.'),
  A('guardian-tech', 65, 'Orbit Labs releases AI model designed to run on laptops', 'Orbit Labs has released an open-weight AI model that can run on consumer laptops, claiming performance comparable to much larger models on standard benchmarks.'),
  A('verge', 60, 'Orbit Labs new AI model is small enough for your laptop', 'Orbit Labs launched an open-weight AI model that runs locally on laptops. The company says it matches larger models on benchmarks.'),
  // Confirmed: science
  A('bbc-sci', 150, 'Telescope detects water vapour in atmosphere of distant rocky planet', 'Astronomers using a space telescope reported detecting water vapour in the atmosphere of a rocky planet 40 light years away, a possible step in the search for habitable worlds.'),
  A('npr-sci', 200, 'Astronomers find water vapor around rocky planet 40 light-years away', 'Researchers reported water vapor in the atmosphere of a rocky exoplanet 40 light-years from Earth, using data from a space telescope.'),
  A('arstechnica', 170, 'Rocky exoplanet 40 light years away shows water vapor signal, telescope data suggests', 'A space telescope has detected a water vapor signal in the atmosphere of a rocky exoplanet about 40 light years away, researchers said.'),
  // Confirmed: sports
  A('nyt-sports', 90, 'Harbor City wins championship with late goal in extra time', 'Harbor City won the league championship on Sunday, scoring in the 117th minute of extra time to beat Ridgeway 2-1.'),
  A('guardian-sport', 110, 'Harbor City clinch title with extra-time winner against Ridgeway', 'Harbor City clinched the championship with a 117th-minute winner, beating Ridgeway 2-1 after extra time.'),
  A('espn', 100, 'Harbor City crowned champions after extra-time goal beats Ridgeway', 'Harbor City are champions after a late extra-time goal gave them a 2-1 win over Ridgeway.'),
  // Confirmed: climate
  A('guardian-climate', 130, 'Record heat prompts wildfire evacuation orders across coastal region', 'Evacuation orders were issued across a coastal region as record temperatures fuelled several wildfires. Officials urged residents to leave.'),
  A('npr-news', 160, 'Wildfires force evacuations as record heat grips coastal region', 'Several wildfires forced evacuations in a coastal region as record heat continued, officials said.'),
  A('nyt-us', 140, 'Record Heat Fuels Coastal Wildfires, Forcing Evacuations', 'Fire officials said wildfires fuelled by record heat forced evacuations across the coastal region, where residents were urged to leave.'),
  // Major story with conflicting figures: sources disagree on the death toll.
  A('bbc-world', 25, 'Earthquake strikes Coastal Province, at least 12 dead', 'An earthquake struck Coastal Province on Monday morning, killing at least 12 people, the national disaster agency said in a statement. Rescue teams are searching collapsed buildings.'),
  A('guardian-world', 30, 'Coastal Province earthquake kills at least 12 as rescuers search rubble', 'At least 12 people were killed when an earthquake hit Coastal Province, the disaster agency said. Rescuers are searching collapsed buildings.'),
  A('nyt-world', 20, 'Earthquake in Coastal Province Leaves at Least 20 Dead', 'An earthquake in Coastal Province killed at least 20 people, local officials said, as rescue teams searched collapsed buildings.'),
  // Major story that fails the stricter bar: 2 sources, anonymous attribution, no primary anchor.
  A('guardian-us', 18, 'Explosion reported at chemical plant, dozens injured, sources say', 'An explosion at a chemical plant has reportedly injured dozens of people, sources say. Authorities have not confirmed the details.'),
  A('nyt-us', 22, 'Chemical Plant Blast Said to Injure Dozens', 'An explosion at a chemical plant reportedly injured dozens, according to people familiar with the situation. Officials have not commented.'),
  // Syndicated wire copy: two outlets, one underlying origin.
  A('nyt-politics', 75, 'City council approves transit expansion plan (AP)', '(AP) The city council voted to approve a transit expansion plan on Sunday night.'),
  A('guardian-us', 85, 'City council votes to approve transit expansion plan', '(AP) The city council voted to approve a transit expansion plan on Sunday night, following months of debate.'),
  // Developing: single tier-1/2 source
  A('npr-health', 45, 'Health agency opens review of new diabetes drug after reports of side effects', 'A national health agency said it opened a review of a new diabetes drug following reports of side effects. No decision has been made.'),
  A('nyt-politics', 30, 'Senate committee schedules hearing on proposed data privacy bill', 'A Senate committee scheduled a hearing next week on a proposed data privacy bill that would set national standards for how companies handle personal data.'),
  // Excluded: single tier-3 source / unverified claim
  A('verge', 20, 'Rumor: Major phone maker to ditch charging ports entirely next year', 'An unnamed source claims a major phone maker will remove all charging ports in next year\'s models. The company has not commented.'),
  A('variety', 25, 'Reported: Studio eyeing reboot of classic franchise, sources say', 'Sources say a studio is considering a reboot of a classic film franchise. Nothing has been confirmed.'),
  A('espn', 15, 'Insider claims star player will retire at end of season', 'An insider claims a star player will announce retirement at season\'s end. The player\'s agent has not responded.'),
];

export function sampleArticles(now = Date.now()) {
  return RAW.map(({ minsAgo, ...a }) => ({ ...a, publishedAt: now - minsAgo * 60000 }));
}
