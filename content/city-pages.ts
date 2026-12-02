// Hand-supplied local content for /service-areas/[city]. A city page publishes
// on its own once it has real completed jobs (lib/cityPages.ts); this file adds
// what makes each page different from the others.
//
// Only write what is true, and cite it. Every number below comes from a source
// listed in that city's `sources`, read directly from the utility's own
// published page or report. No estimates, no third-party aggregators, no
// invented jobs, customers, reviews, addresses or claims of a physical location
// outside Lehi. If a utility publishes no hardness figure we can cite, say so
// (see `noHardness`) rather than guessing one.
//
// Photos: drop real job photos in public/images/cities/ with descriptive
// filenames, then list them here with alt text that states only what the photo
// shows. Never use customer-identifying shots (house numbers, faces, streets).
//
// Keys are URL slugs: lowercase, hyphenated ("south-jordan").
import type { FaqItem } from "@/lib/faq";
import { SOURCE_LINKS, type SourceLink } from "@/lib/sources";

export type CityPhoto = { src: string; alt: string; caption: string };

export type CityWater = {
  // Each paragraph is a sourced statement about the city's water supply.
  paragraphs: string[];
  sources: SourceLink[];
};

export type CityContent = {
  intro?: string;
  // Per-page <meta description>; falls back to a generic one built from the name.
  description?: string;
  localNotes?: string[];
  water?: CityWater;
  // Set when the utility's own report was read and states no hardness figure.
  noHardness?: string;
  // Slugs of nearby city pages to link (only published ones are shown).
  nearby?: string[];
  faqs?: FaqItem[];
  photos?: CityPhoto[];
  // Bump when you edit this city's content; feeds dateModified and the sitemap.
  updated?: string; // ISO date, e.g. "2026-12-02"
};

const UPDATED = "2026-12-02";

// Jordan Valley Water Conservancy District's 2025 report, system-wide. Shared
// by the cities that buy their water from it.
const JVWCD_FIGURE =
  "Jordan Valley Water’s 2025 report, which covers its whole system, gives total hardness averaging 182.4 mg/L (about 10.7 grains per gallon), with readings from 16 to 381 mg/L.";

// SLC Public Utilities' 2025 report, by source.
const SLC_FIGURE =
  "Its 2025 water quality report lists hardness by source: the canyon treatment plants ran from 136 to 212 mg/L (8.0 to 12.4 grains per gallon) and the city’s wells from 154 to 571 mg/L (9.6 to 33.4 grains per gallon).";

export const CITY_CONTENT: Record<string, CityContent> = {
  "park-city": {
    description:
      "Park City publishes quarterly hardness results: 161 to 415 mg/L across eight areas. See what that means for your ice machine and book a cleaning.",
    water: {
      paragraphs: [
        "Homes inside Park City are supplied by the Park City Water Department, which runs three treatment plants (Quinns Junction, 3Kings and Spiro) and draws on eight culinary water sources.",
        "The city tests hardness quarterly at eight sampling areas (Iron Canyon, Park Meadows, Fairway Hills, Prospector, Old Town, Lower Deer Valley, Upper Deer Valley and Thaynes) and publishes the results. From the fourth quarter of 2025 through the third quarter of 2026, readings ranged from 161 to 415 mg/L, about 9 to 24 grains per gallon. 31 of the 32 readings were above 180 mg/L (10.5 grains per gallon), the level the U.S. Geological Survey classifies as very hard.",
        "The city’s own water report notes that hardness changes with which sources are in use and with the season, so the figure at one address can differ from another across town, and from one quarter to the next.",
      ],
      sources: [
        SOURCE_LINKS.parkCityWater,
        SOURCE_LINKS.parkCityQuality,
        SOURCE_LINKS.parkCityCcr2026,
        SOURCE_LINKS.usgs,
      ],
    },
    nearby: ["kamas", "peoa", "salt-lake-city"],
    faqs: [
      {
        q: "How hard is the water in Park City?",
        a: "Park City’s quarterly testing, from the fourth quarter of 2025 through the third quarter of 2026, showed 161 to 415 mg/L across eight sampling areas. 31 of the 32 readings were above the 180 mg/L very-hard line.",
      },
      {
        q: "Is the water the same across Park City?",
        a: "No. The city samples eight areas, and results differ by area and by quarter, so one number can’t describe every address.",
      },
    ],
    updated: UPDATED,
  },

  "salt-lake-city": {
    description:
      "Salt Lake City’s utility reports water hardness from 136 mg/L to 571 mg/L depending on source. What that means for an ice machine, and how to book.",
    water: {
      paragraphs: [
        "Salt Lake City Public Utilities supplies Salt Lake City, and its service area also includes portions of Millcreek, Holladay, Cottonwood Heights and other communities.",
        SLC_FIGURE,
        "In summer, when mountain stream runoff decreases, the utility supplements its supply with groundwater from wells, which is combined with treated surface water. So water at the same address can read harder in August than it did in March.",
      ],
      sources: [SOURCE_LINKS.slcDpu2025, SOURCE_LINKS.usgs],
    },
    nearby: ["holladay", "south-salt-lake", "cottonwood-heights", "sandy"],
    faqs: [
      {
        q: "Does the hardness of Salt Lake City water change through the year?",
        a: "The utility says it adds well water to its supply in summer, and its own report shows wells running much harder than the canyon plants (154 to 571 mg/L against 136 to 212 mg/L). So it can.",
      },
    ],
    updated: UPDATED,
  },

  holladay: {
    description:
      "Ice machine cleaning in Holladay, Utah. Portions of Holladay are served by Salt Lake City Public Utilities, which reports 136 to 571 mg/L hardness.",
    localNotes: [
      "Holladay mixes older homes with renovated kitchens and newer builds, so some ice machines went in during a remodel instead of the original build. Those tend to sit tighter in the cabinet and are more particular about drainage.",
    ],
    water: {
      paragraphs: [
        "Salt Lake City Public Utilities says its service area includes portions of Holladay, so which utility supplies an address depends on where it is. Your water bill shows your supplier.",
        SLC_FIGURE,
        "In summer the utility supplements its supply with groundwater from wells, so the same address can see harder water in August than in March.",
      ],
      sources: [SOURCE_LINKS.slcDpu2025, SOURCE_LINKS.usgs],
    },
    nearby: ["salt-lake-city", "cottonwood-heights", "south-salt-lake", "sandy"],
    updated: UPDATED,
  },

  "south-jordan": {
    description:
      "South Jordan buys its water from Jordan Valley Water, which reports 182.4 mg/L average hardness. What that means for your ice machine, and how to book.",
    water: {
      paragraphs: [
        "South Jordan buys its drinking water from Jordan Valley Water Conservancy District. The city says the main sources are the Deer Creek and Jordanelle reservoirs and the Provo River watershed, plus some groundwater.",
        "The city’s water page lists hardness as 7 to 10 grains per gallon, which it calls hard.",
        JVWCD_FIGURE,
        "The two figures come from different sources and cover different areas, so treat them as a range rather than one number for your home.",
      ],
      sources: [
        SOURCE_LINKS.southJordanWater,
        SOURCE_LINKS.jvwcd2025,
        SOURCE_LINKS.usgs,
      ],
    },
    nearby: ["riverton", "draper", "bluffdale", "sandy"],
    faqs: [
      {
        q: "How hard is South Jordan’s water?",
        a: "The city lists 7 to 10 grains per gallon. Jordan Valley Water, which supplies it, reports a system-wide average of 182.4 mg/L (about 10.7 grains per gallon) for 2025.",
      },
    ],
    updated: UPDATED,
  },

  riverton: {
    description:
      "Riverton’s wholesale water provider, Jordan Valley Water, reports 182.4 mg/L average hardness. What that means for your ice machine, and how to book.",
    water: {
      paragraphs: [
        "Riverton City distributes culinary water to its residents, and Jordan Valley Water Conservancy District is its wholesale culinary water provider.",
        "We haven’t found a hardness figure published by Riverton City itself. The supplier’s number is the best we can cite.",
        JVWCD_FIGURE,
        "An average of 182.4 mg/L sits just above 180 mg/L, the level the U.S. Geological Survey classifies as very hard, and the readings behind it run well above and below that.",
      ],
      sources: [
        SOURCE_LINKS.rivertonCulinary,
        SOURCE_LINKS.jvwcd2025,
        SOURCE_LINKS.usgs,
      ],
    },
    nearby: ["south-jordan", "bluffdale", "draper"],
    updated: UPDATED,
  },

  draper: {
    description:
      "Draper contracts with Jordan Valley Water, which reports 182.4 mg/L average water hardness. Ice machine cleaning in Draper, Utah. Book online.",
    water: {
      paragraphs: [
        "Draper City contracts with Jordan Valley Water Conservancy District for its water.",
        JVWCD_FIGURE,
        "That range reflects the district’s whole system, not any one neighborhood.",
      ],
      sources: [SOURCE_LINKS.draperWater, SOURCE_LINKS.jvwcd2025, SOURCE_LINKS.usgs],
    },
    nearby: ["sandy", "riverton", "bluffdale", "south-jordan", "lehi"],
    updated: UPDATED,
  },

  bluffdale: {
    description:
      "Bluffdale buys water from Jordan Valley Water, which reports 182.4 mg/L average hardness. Ice machine cleaning in Bluffdale, Utah. Book online.",
    water: {
      paragraphs: [
        "Bluffdale buys its water from Jordan Valley Water Conservancy District, which uses both surface and groundwater sources.",
        JVWCD_FIGURE,
      ],
      sources: [SOURCE_LINKS.bluffdaleWater, SOURCE_LINKS.jvwcd2025, SOURCE_LINKS.usgs],
    },
    nearby: ["riverton", "draper", "south-jordan", "lehi"],
    updated: UPDATED,
  },

  highland: {
    description:
      "Highland City’s water page states 14 grains per gallon of hardness. What that means for an ice machine, and how to book a cleaning in Highland, Utah.",
    water: {
      paragraphs: [
        "Highland City’s water hardness page states a hardness of 14 grains per gallon, about 240 mg/L. The page isn’t dated. That is above the 10.5 grains per gallon the U.S. Geological Survey classifies as very hard.",
        "The city’s 2024 water report says the water it provides comes from groundwater.",
      ],
      sources: [SOURCE_LINKS.highlandHardness, SOURCE_LINKS.highland2024, SOURCE_LINKS.usgs],
    },
    nearby: ["alpine", "american-fork", "lehi"],
    updated: UPDATED,
  },

  lehi: {
    description:
      "Uinta Ice Co. is based in Lehi, Utah. Lehi’s water comes from wells, springs and surface water; see its published figures and book a cleaning.",
    water: {
      paragraphs: [
        "Lehi City’s 2025 water quality report lists its sources as seven wells, three springs, and surface water supplied by the Central Utah Water Conservancy District.",
      ],
      sources: [SOURCE_LINKS.lehi2025],
    },
    noHardness:
      "The report doesn’t state hardness. It does list total dissolved solids, a broader measure of the minerals in the water, at 120 to 388 ppm for 2025.",
    nearby: ["american-fork", "highland", "alpine", "bluffdale", "draper"],
    updated: UPDATED,
  },

  alpine: {
    localNotes: [
      "Alpine and the neighboring foothill communities are where a good share of our work is. Many homes here are newer builds with the ice machine in a kitchen island or a butler’s pantry, usually an undercounter unit installed during the build and panel-fronted to match the cabinets.",
      "A machine the builder installed doesn’t come with a maintenance conversation, so many have never been serviced.",
    ],
    noHardness:
      "We haven’t found a hardness figure published by Alpine’s water system that we can cite, so we don’t quote one.",
    nearby: ["highland", "lehi", "american-fork"],
    updated: UPDATED,
  },

  // Cities below have no distinct sourced content yet; they render the shared
  // sections only and are candidates to fold into /service-areas.
  "american-fork": { nearby: ["lehi", "highland", "alpine"] },
  "cottonwood-heights": {
    nearby: ["holladay", "sandy", "salt-lake-city", "draper"],
  },
  eden: { nearby: ["morgan", "henefer"] },
  henefer: { nearby: ["morgan", "eden"] },
  kamas: { nearby: ["park-city", "peoa"] },
  mapleton: {
    noHardness:
      "Mapleton City’s 2025 water quality report doesn’t state hardness, so we don’t quote a figure.",
    nearby: ["springville"],
  },
  morgan: { nearby: ["eden", "henefer"] },
  peoa: { nearby: ["kamas", "park-city"] },
  sandy: { nearby: ["draper", "cottonwood-heights", "south-jordan", "holladay"] },
  "south-salt-lake": { nearby: ["salt-lake-city", "holladay"] },
  springville: {
    noHardness:
      "Springville City’s 2025 water quality report doesn’t state hardness, so we don’t quote a figure.",
    nearby: ["mapleton"],
  },
};
