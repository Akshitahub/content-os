export type OccasionCategory = "festival" | "awareness" | "shopping"

export type OccasionNiche = "fashion" | "beauty" | "home" | "food"

/** Whole-word keywords matched against the brand's free-text niche ("What
 * you sell"). Checked in this order, so "home bakery" is food, not home. */
const NICHE_KEYWORDS: [OccasionNiche, RegExp][] = [
  ["food", /\b(food|foods|bakery|bakeries|baker|baked|cake|cakes|snack|snacks|sweet|sweets|mithai|chocolate|chocolates|dessert|desserts|tea|coffee|spice|spices|masala|pickle|pickles|beverage|beverages|restaurant|cafe|catering|cloud kitchen)\b/i],
  ["beauty", /\b(beauty|skin|skincare|cosmetic|cosmetics|makeup|make-up|haircare|hair|salon|nail|nails|fragrance|fragrances|perfume|perfumes)\b/i],
  ["fashion", /\b(fashion|apparel|clothing|clothes|wear|womenswear|menswear|kidswear|ethnic|saree|sarees|sari|kurta|kurtas|kurti|kurtis|lehenga|lehengas|dress|dresses|boutique|footwear|shoes)\b/i],
  ["home", /\b(home|homeware|homewares|decor|décor|furniture|furnishing|furnishings|interior|interiors|kitchenware|candle|candles|bedding|linen|linens)\b/i],
]

/**
 * The single merged source of truth for every occasion both the dashboard's
 * "Upcoming occasions" card and Autopilot's occasionsNote prompt draw from --
 * replaces the old lib/occasions/occasions-data.ts and
 * lib/data/indian-occasions.ts, which duplicated the same festival list with
 * different, both-wrong hardcoded dates (see festival_dates migration for
 * why). Each entry carries whichever consumer-specific fields it needs:
 * category+suggestedAngle for the dashboard card, emoji+content_angle+
 * hashtags+vibe for Autopilot's prompt -- an entry only used by one consumer
 * simply omits the other's fields rather than being given fabricated
 * content nobody asked for (see getFestivalOccasionsInWindow, which filters
 * each caller to entries that actually have what it needs).
 */
export interface FestivalCatalogEntry {
  /** Stable id -- React key, and the row key in the festival_dates cache table. */
  id: string
  name: string
  /** "MM-DD" -- used only when the festival_dates cache has no row for this
   * festival+year yet (before the first cron run, or a genuine API miss).
   * For lunar/lunisolar/Hijri festivals this is necessarily an approximation
   * of a date that actually moves every year -- resolveViaApi is what fixes
   * that whenever the cache has real data. */
  fallbackDate: string
  /** True for every festival whose real date isn't a fixed Gregorian day --
   * lunar, lunisolar, and Hijri-calendar festivals all shift year to year,
   * so these are the ones the yearly cron actually resolves via TathaAstu.
   * False for fixed-Gregorian dates (Independence Day, Christmas, etc.),
   * which never need an API call since fallbackDate is already exactly
   * correct every year. */
  resolveViaApi: boolean
  /** Name variants to match against TathaAstu's festival names (which don't
   * necessarily match our own naming -- e.g. "Ganesha Chaturthi" vs our
   * "Ganesh Chaturthi"). Only present when resolveViaApi is true. Matching
   * is case-insensitive and punctuation-insensitive (see
   * normalizeForMatch in resolve-and-cache-festival-dates.ts). */
  apiNameVariants?: string[]

  // ── Dashboard card fields (components/dashboard/UpcomingOccasions.tsx) ──
  category?: OccasionCategory
  /** Advice to the brand owner, shown only on the dashboard card. Never use
   * it as a post topic: it talks about "your audience", not to customers. */
  suggestedAngle?: string
  /** Customer-facing post topic, present on every entry with a
   * suggestedAngle. Works for any product category and promises nothing
   * (no offers, discounts or brand facts). Read it through getOccasionTopic. */
  topic?: string
  /** Sharper topics for the biggest occasions, by the brand's niche. */
  topicByNiche?: Partial<Record<OccasionNiche, string>>

  // ── Autopilot prompt fields (lib/ai/fastlane.ts's occasionsNote) ────────
  emoji?: string
  content_angle?: string
  hashtags?: string[]
  vibe?: string
}

export const FESTIVAL_CATALOG: FestivalCatalogEntry[] = [
  // ── January ────────────────────────────────────────────────────────────
  {
    id: "new-year-day", name: "New Year's Day", fallbackDate: "01-01", resolveViaApi: false,
    category: "shopping", suggestedAngle: "'New year, new ritual' — launch-ready content for your January audience",
    topic: "Small, easy habits worth starting this new year",
    topicByNiche: {
      fashion: "New year, same wardrobe? 5 easy ways to restyle what you own",
      beauty: "New year, new routine? 5 simple skincare habits worth starting",
      home: "New year, fresh space: easy ways to refresh your home without starting over",
      food: "New year eating: simple, tasty ideas that are easy to stick with",
    },
    emoji: "🎉", content_angle: "New beginnings, resolutions, fresh start",
    hashtags: ["#NewYear", "#NewBeginnings", "#FreshStart", "#NewYearNewMe"], vibe: "inspirational",
  },
  {
    id: "end-of-season-sale", name: "End of Season Sale", fallbackDate: "01-07", resolveViaApi: false,
    category: "shopping", suggestedAngle: "Last-chance urgency: bundle deals and 'clear old stock' messaging",
    topic: "As the season changes: what's worth getting before it ends",
  },
  {
    id: "lohri", name: "Lohri", fallbackDate: "01-13", resolveViaApi: true, apiNameVariants: ["lohri"],
    category: "festival", suggestedAngle: "Warmth and togetherness — Punjabi culture content gets major organic reach",
    topic: "Bonfire nights and warm get-togethers: what makes Lohri special",
  },
  {
    id: "makar-sankranti", name: "Makar Sankranti", fallbackDate: "01-14", resolveViaApi: true, apiNameVariants: ["makar sankranti", "sankranti"],
    category: "festival", suggestedAngle: "New season, new beginnings — tie your product to harvest and renewal energy",
    topic: "Kites, til-gud and fresh starts: small ways to welcome the new season",
    emoji: "🪁", content_angle: "Harvest, kites, sesame sweets, new season",
    hashtags: ["#MakarSankranti", "#Sankranti", "#KiteFestival", "#Tilgud"], vibe: "festive",
  },
  {
    id: "pongal", name: "Pongal", fallbackDate: "01-14", resolveViaApi: true, apiNameVariants: ["pongal"],
    category: "festival", suggestedAngle: "South Indian audience angle; gratitude and tradition-forward content",
    topic: "Pongal traditions worth passing on, and the gratitude behind them",
    emoji: "🍚", content_angle: "Harvest festival, South Indian celebration, gratitude",
    hashtags: ["#Pongal", "#HappyPongal", "#SouthIndia", "#Harvest"], vibe: "festive",
  },
  {
    id: "republic-day", name: "Republic Day", fallbackDate: "01-26", resolveViaApi: false,
    category: "shopping", suggestedAngle: "Patriotic sale moment; 'Made in India' and local craftsmanship content converts",
    topic: "Republic Day: celebrating the Indian crafts and traditions we love",
    emoji: "🇮🇳", content_angle: "Patriotism, India pride, unity",
    hashtags: ["#RepublicDay", "#JaiHind", "#ProudIndian", "#MadeInIndia"], vibe: "inspirational",
  },

  // ── February ───────────────────────────────────────────────────────────
  {
    id: "vasant-panchami", name: "Vasant Panchami", fallbackDate: "02-02", resolveViaApi: true, apiNameVariants: ["vasant panchami", "basant panchami"],
    category: "festival", suggestedAngle: "Arrival of spring; yellow palette + knowledge and beauty themes perform well",
    topic: "Welcoming spring: why yellow is everywhere on Vasant Panchami",
  },
  {
    id: "valentines-day", name: "Valentine's Day", fallbackDate: "02-14", resolveViaApi: false,
    category: "shopping", suggestedAngle: "Gift guide format — position your product as the perfect gesture, not just a purchase",
    topic: "Thoughtful Valentine's Day gift ideas, for someone special or for yourself",
    topicByNiche: {
      fashion: "What to wear on Valentine's Day: easy looks for a dinner date or a day out",
      beauty: "Valentine's Day glow: simple makeup and self-care ideas",
      home: "Setting the mood at home: easy ideas for a cosy Valentine's evening",
      food: "Valentine's Day treats to make or share with someone you love",
    },
    emoji: "❤️", content_angle: "Love, gifting, couples, self-love",
    hashtags: ["#ValentinesDay", "#Love", "#GiftIdeas", "#SelfLove"], vibe: "emotional",
  },

  // ── March ──────────────────────────────────────────────────────────────
  {
    id: "womens-day", name: "International Women's Day", fallbackDate: "03-08", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Tell the story of the women you're built for — or who built you",
    topic: "Celebrating the women who inspire us every day",
    topicByNiche: {
      fashion: "Dressing for yourself: celebrating women who wear what they love",
      beauty: "Beauty on your own terms: celebrating the women who inspire us",
      home: "Celebrating the women who make a house feel like home",
      food: "Celebrating the women behind the recipes we grew up with",
    },
    emoji: "👩", content_angle: "Women empowerment, celebrating women, she-economy",
    hashtags: ["#WomensDay", "#IWD", "#WomenEmpowerment", "#SheLeads"], vibe: "inspirational",
  },
  {
    id: "holi", name: "Holi", fallbackDate: "03-14", resolveViaApi: true, apiNameVariants: ["holi"],
    category: "festival", suggestedAngle: "Colour, joy, and gifting — one of the biggest impulse-buy moments of the year",
    topic: "Holi is here: easy ways to enjoy the colours and the get-togethers",
    topicByNiche: {
      fashion: "What to wear for Holi: comfy outfits you won't mind getting colourful",
      beauty: "Before and after Holi: simple ways to care for your skin and hair",
      home: "Hosting Holi at home: easy ideas for a colourful, stress-free get-together",
      food: "Holi treats: gujiya, thandai and other festive favourites",
    },
    emoji: "🎨", content_angle: "Colors, celebration, joy, togetherness",
    hashtags: ["#Holi", "#HappyHoli", "#ColorsOfHoli", "#FestivalOfColors"], vibe: "festive",
  },
  {
    id: "eid-al-fitr", name: "Eid al-Fitr", fallbackDate: "03-31", resolveViaApi: true, apiNameVariants: ["eid al-fitr", "eid ul fitr", "eid-ul-fitr"],
    category: "festival", suggestedAngle: "Gifting and celebration; festive packaging and bundle angles work very well",
    topic: "Eid Mubarak: sharing joy, food and gifts with the people you love",
  },
  {
    id: "ugadi", name: "Ugadi / Gudi Padwa", fallbackDate: "03-29", resolveViaApi: true, apiNameVariants: ["ugadi", "gudi padwa"],
    category: "festival", suggestedAngle: "New year for South and West India; fresh-start messaging resonates deeply",
    topic: "Ugadi and Gudi Padwa: fresh starts and the traditions that mark them",
  },

  // ── April ──────────────────────────────────────────────────────────────
  {
    id: "world-health-day", name: "World Health Day", fallbackDate: "04-07", resolveViaApi: false,
    emoji: "🏥", content_angle: "Wellness, health, self-care",
    hashtags: ["#WorldHealthDay", "#HealthIsWealth", "#Wellness", "#SelfCare"], vibe: "educational",
  },
  {
    id: "ram-navami", name: "Ram Navami", fallbackDate: "04-06", resolveViaApi: true, apiNameVariants: ["ram navami"],
    category: "festival", suggestedAngle: "Devotion and tradition; spiritual and handcrafted product categories see a spike",
    topic: "Ram Navami: the traditions and simple rituals of the day",
  },
  {
    id: "ambedkar-jayanti", name: "Ambedkar Jayanti", fallbackDate: "04-14", resolveViaApi: false,
    emoji: "🕊️", content_angle: "Equality, social justice, inclusivity",
    hashtags: ["#AmbedkarJayanti", "#Equality", "#SocialJustice", "#JaiBhim"], vibe: "inspirational",
  },
  {
    id: "baisakhi", name: "Baisakhi", fallbackDate: "04-13", resolveViaApi: true, apiNameVariants: ["baisakhi", "vaisakhi"],
    category: "festival", suggestedAngle: "Harvest and celebration; vibrant, energetic content for a Punjab-leaning audience",
    topic: "Baisakhi: harvest, bhangra and the joy of celebrating together",
  },
  {
    id: "earth-day", name: "Earth Day", fallbackDate: "04-22", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Spotlight one real thing your brand does for the planet — authenticity over greenwashing",
    topic: "Small, everyday choices that are kinder to the planet",
    emoji: "🌍", content_angle: "Sustainability, eco-friendly, environment",
    hashtags: ["#EarthDay", "#Sustainability", "#EcoFriendly", "#GreenLiving"], vibe: "educational",
  },

  // ── May ────────────────────────────────────────────────────────────────
  {
    id: "labour-day", name: "Labour Day", fallbackDate: "05-01", resolveViaApi: false,
    emoji: "🛠️", content_angle: "Hard work, appreciation, team story",
    hashtags: ["#LabourDay", "#MayDay", "#HardWork", "#TeamAppreciation"], vibe: "inspirational",
  },
  {
    id: "buddha-purnima", name: "Buddha Purnima", fallbackDate: "05-12", resolveViaApi: true, apiNameVariants: ["buddha purnima", "buddha jayanti"],
    category: "festival", suggestedAngle: "Mindfulness and inner peace; wellness and meditation product tie-ins",
    topic: "Buddha Purnima: simple ways to bring a little calm into your day",
  },
  {
    id: "mothers-day", name: "Mother's Day", fallbackDate: "05-11", resolveViaApi: false,
    category: "shopping", suggestedAngle: "Emotional gifting content — moms over metrics today; story beats product spec",
    topic: "For the moms who do it all: gift ideas that say thank you",
    emoji: "💐", content_angle: "Gifting for moms, appreciation, love",
    hashtags: ["#MothersDay", "#MomLove", "#GiftForMom", "#HappyMothersDay"], vibe: "emotional",
  },

  // ── June ───────────────────────────────────────────────────────────────
  {
    id: "pride-month", name: "Pride Month", fallbackDate: "06-01", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Support authentically — feature your community, don't just swap your logo colour",
    topic: "Pride Month: love is love, and everyone deserves to be seen",
  },
  {
    id: "world-environment-day", name: "World Environment Day", fallbackDate: "06-05", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Share one real sustainability fact about your brand or supply chain",
    topic: "World Environment Day: everyday habits that help the planet",
    emoji: "🌿", content_angle: "Sustainability, green choices, eco values",
    hashtags: ["#WorldEnvironmentDay", "#GoGreen", "#Sustainability", "#EcoConscious"], vibe: "educational",
  },
  {
    id: "eid-al-adha", name: "Eid al-Adha", fallbackDate: "06-07", resolveViaApi: true, apiNameVariants: ["eid al-adha", "eid ul adha", "eid-ul-adha", "bakrid", "bakr-id"],
    category: "festival", suggestedAngle: "Giving and gratitude; premium gifting and hospitality content performs well",
    topic: "Eid al-Adha: the spirit of giving, sharing and gratitude",
  },
  {
    id: "world-wellness-day", name: "World Wellness Day", fallbackDate: "06-14", resolveViaApi: false,
    category: "awareness", suggestedAngle: "What does wellness look like for your customer? Story-first content wins today",
    topic: "What feeling well looks like: small daily habits that help",
  },
  {
    id: "fathers-day", name: "Father's Day", fallbackDate: "06-15", resolveViaApi: false,
    category: "shopping", suggestedAngle: "Dads are often the hardest to shop for — solve that problem with your product",
    topic: "Father's Day gift ideas for the dad who says he needs nothing",
    emoji: "👨", content_angle: "Gifting for dads, appreciation, family",
    hashtags: ["#FathersDay", "#DadLove", "#GiftForDad", "#HappyFathersDay"], vibe: "emotional",
  },
  {
    id: "yoga-day", name: "International Yoga Day", fallbackDate: "06-21", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Wellness lifestyle content: how your product fits a mindful daily routine",
    topic: "International Yoga Day: easy ways to make a little time for yourself",
    emoji: "🧘", content_angle: "Wellness, mindfulness, Indian culture",
    hashtags: ["#YogaDay", "#InternationalYogaDay", "#Mindfulness", "#Wellness"], vibe: "educational",
  },
  {
    id: "social-media-day", name: "Social Media Day", fallbackDate: "06-30", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Behind-the-scenes of your own content process — real and relatable wins",
    topic: "Social Media Day: thank you for following along",
  },

  // ── July ───────────────────────────────────────────────────────────────
  {
    id: "kargil-vijay-diwas", name: "Kargil Vijay Diwas", fallbackDate: "07-26", resolveViaApi: false,
    emoji: "🪖", content_angle: "Patriotism, bravery, tribute to soldiers",
    hashtags: ["#KargilVijayDiwas", "#JaiHind", "#IndianArmy", "#Salute"], vibe: "inspirational",
  },

  // ── August ─────────────────────────────────────────────────────────────
  {
    id: "friendship-day", name: "Friendship Day", fallbackDate: "08-03", resolveViaApi: false,
    category: "shopping", suggestedAngle: "'Gift your bestie' — bundle and duo-pack content performs particularly well",
    topic: "Friendship Day: gift ideas for the friends who've always got your back",
  },
  {
    id: "raksha-bandhan", name: "Raksha Bandhan", fallbackDate: "08-09", resolveViaApi: true, apiNameVariants: ["raksha bandhan", "rakhi", "rakshabandhan"],
    category: "festival", suggestedAngle: "Brother-sister gifting peak — one of the top gifting moments in India all year",
    topic: "Rakhi gift ideas for brothers and sisters, near or far",
    topicByNiche: {
      fashion: "Rakhi outfits: easy festive looks for brothers and sisters",
      beauty: "Rakhi gift ideas for the sibling who loves a little self-care",
      home: "Rakhi gift ideas for siblings who love their space",
      food: "Sweet Rakhi gift ideas to share with your siblings",
    },
    emoji: "🪢", content_angle: "Siblings, gifting, love, bonds",
    hashtags: ["#RakshaBandhan", "#Rakhi", "#SiblingLove", "#RakhiSpecial"], vibe: "emotional",
  },
  {
    id: "independence-day", name: "Independence Day", fallbackDate: "08-15", resolveViaApi: false,
    category: "festival", suggestedAngle: "'Proudly Indian' brand story; spotlight local sourcing or artisan craftsmanship",
    topic: "Happy Independence Day: celebrating the Indian crafts and traditions we love",
    emoji: "🇮🇳", content_angle: "India pride, patriotism, Made in India",
    hashtags: ["#IndependenceDay", "#JaiHind", "#MadeInIndia", "#ProudIndian"], vibe: "inspirational",
  },
  {
    id: "janmashtami", name: "Janmashtami", fallbackDate: "08-16", resolveViaApi: true, apiNameVariants: ["janmashtami", "krishna janmashtami"],
    category: "festival", suggestedAngle: "Devotion and tradition — spiritual, handmade, and cultural product angles",
    topic: "Janmashtami: celebrating Krishna's birth with family, food and tradition",
    emoji: "🪷", content_angle: "Krishna, devotion, Indian culture, sweets",
    hashtags: ["#Janmashtami", "#HappyJanmashtami", "#JaiShreeKrishna", "#Krishna"], vibe: "festive",
  },
  {
    id: "onam", name: "Onam", fallbackDate: "08-26", resolveViaApi: true, apiNameVariants: ["onam", "thiruvonam"],
    category: "festival", suggestedAngle: "Kerala's biggest festival; gift hampers and traditional product stories connect well",
    topic: "Onam: pookalam, sadya and the joy of coming home",
  },
  {
    id: "womens-equality-day", name: "Women's Equality Day", fallbackDate: "08-26", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Amplify female voices in your community — founder story or customer spotlight",
    topic: "Women's Equality Day: celebrating women who make their own way",
  },
  {
    id: "ganesh-chaturthi", name: "Ganesh Chaturthi", fallbackDate: "09-14", resolveViaApi: true, apiNameVariants: ["ganesh chaturthi", "ganesha chaturthi", "vinayaka chaturthi"],
    category: "festival", suggestedAngle: "Community celebration week; eco-friendly and handmade products shine right now",
    topic: "Ganpati Bappa Morya: ways to celebrate Ganesh Chaturthi with family",
    emoji: "🐘", content_angle: "Ganpati, celebration, new beginnings, prosperity",
    hashtags: ["#GaneshChaturthi", "#GanpatiBappaMorya", "#GaneshUtsav"], vibe: "festive",
  },

  // ── September ──────────────────────────────────────────────────────────
  {
    id: "teachers-day", name: "Teachers' Day", fallbackDate: "09-05", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Gift a teacher angle; appreciation and gratitude storytelling performs well",
    topic: "Teachers' Day: simple ways to thank the teachers who shaped you",
    emoji: "🎓", content_angle: "Gratitude, learning, mentorship",
    hashtags: ["#TeachersDay", "#HappyTeachersDay", "#Gratitude", "#GuruShishya"], vibe: "inspirational",
  },
  {
    id: "world-beauty-day", name: "World Beauty Day", fallbackDate: "09-09", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Celebrate your customer's natural beauty — ritual content or before/after stories",
    topic: "World Beauty Day: celebrating beauty in every shape, shade and age",
  },
  {
    id: "navratri", name: "Navratri", fallbackDate: "10-11", resolveViaApi: true, apiNameVariants: ["navratri", "sharad navratri"],
    category: "festival", suggestedAngle: "Nine nights of celebration — festive dressing, gifting, and tradition content",
    topic: "Nine nights of Navratri: colours, garba and getting ready for each day",
    topicByNiche: {
      fashion: "Navratri outfit ideas for all nine nights",
      beauty: "Navratri makeup that stays put through a night of garba",
      home: "Simple ways to decorate your home for Navratri",
      food: "Navratri fasting recipes that are easy and satisfying",
    },
  },

  // ── October ────────────────────────────────────────────────────────────
  {
    id: "gandhi-jayanti", name: "Gandhi Jayanti", fallbackDate: "10-02", resolveViaApi: false,
    emoji: "🕊️", content_angle: "Values, simplicity, sustainability, non-violence",
    hashtags: ["#GandhiJayanti", "#Bapu", "#MahatmaGandhi", "#Ahimsa"], vibe: "inspirational",
  },
  {
    id: "dussehra", name: "Dussehra", fallbackDate: "10-20", resolveViaApi: true, apiNameVariants: ["dussehra", "vijayadashami", "dasara"],
    category: "festival", suggestedAngle: "Victory of good; new-beginnings angle — great for product launches",
    topic: "Dussehra: celebrating good over evil and fresh beginnings",
    emoji: "🪔", content_angle: "Victory of good, celebration, festive season begins",
    hashtags: ["#Dussehra", "#Vijayadashami", "#FestiveSeason"], vibe: "festive",
  },
  {
    id: "durga-puja", name: "Durga Puja", fallbackDate: "10-19", resolveViaApi: true, apiNameVariants: ["durga puja", "durgotsav"],
    category: "festival", suggestedAngle: "Bengal's biggest festival week; pandal culture and gifting content connect strongly",
    topic: "Durga Puja: pandal hopping, bhog and time with family",
    emoji: "🙏", content_angle: "Goddess Durga, community celebration, Bengali culture",
    hashtags: ["#DurgaPuja", "#ShubhoDurgaPuja", "#Durgotsav"], vibe: "festive",
  },
  {
    id: "world-mental-health-day", name: "World Mental Health Day", fallbackDate: "10-10", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Self-care and gentleness; soft, reassuring content over hard sell today",
    topic: "World Mental Health Day: small, gentle ways to look after yourself",
  },
  {
    id: "karwa-chauth", name: "Karwa Chauth", fallbackDate: "10-29", resolveViaApi: true, apiNameVariants: ["karwa chauth", "karva chauth"],
    category: "festival", suggestedAngle: "Celebration of love; jewellery, beauty, and gifting content spikes strongly",
    topic: "Karwa Chauth: celebrating love, rituals and getting ready together",
  },
  {
    id: "dhanteras", name: "Dhanteras", fallbackDate: "11-06", resolveViaApi: true, apiNameVariants: ["dhanteras", "dhantrayodashi"],
    category: "festival", suggestedAngle: "Biggest purchase day of the year — 'auspicious buy' messaging in any category",
    topic: "Dhanteras: what people traditionally buy, and why it's considered lucky",
  },
  {
    id: "diwali", name: "Diwali", fallbackDate: "11-08", resolveViaApi: true, apiNameVariants: ["diwali", "deepavali"],
    category: "festival", suggestedAngle: "The biggest content moment of the year — gifting, celebration, and limited editions",
    topic: "Diwali gift ideas for family and friends, and little ways to make the festival brighter",
    topicByNiche: {
      fashion: "What to wear this Diwali: festive looks for every celebration",
      beauty: "Diwali glow: simple skincare and makeup ideas for the festive week",
      home: "Getting your home Diwali-ready: easy decor ideas",
      food: "Diwali sweets and snacks to make, share or gift",
    },
    emoji: "🪔", content_angle: "Gifting, celebration, lights, prosperity, festive sales",
    hashtags: ["#Diwali", "#HappyDiwali", "#FestiveOfLights", "#DiwaliSale"], vibe: "festive",
  },
  {
    id: "halloween", name: "Halloween", fallbackDate: "10-31", resolveViaApi: false,
    emoji: "🎃", content_angle: "Fun, spooky theme, costume season",
    hashtags: ["#Halloween", "#SpookySeason", "#TrickOrTreat"], vibe: "entertaining",
  },
  {
    id: "bhai-dooj", name: "Bhai Dooj", fallbackDate: "11-11", resolveViaApi: true, apiNameVariants: ["bhai dooj", "bhai tika"],
    category: "festival", suggestedAngle: "Extend your Diwali gifting window — brother-sister gifting content again",
    topic: "Bhai Dooj: celebrating the bond between brothers and sisters",
  },
  {
    id: "chhath-puja", name: "Chhath Puja", fallbackDate: "11-15", resolveViaApi: true, apiNameVariants: ["chhath puja", "chhath"],
    category: "festival", suggestedAngle: "Devotion and nature-forward content; earthy and spiritual product categories",
    topic: "Chhath Puja: the rituals, the offerings and the devotion behind them",
  },

  // ── November ───────────────────────────────────────────────────────────
  {
    id: "world-vegan-day", name: "World Vegan Day", fallbackDate: "11-01", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Cruelty-free and plant-based angle; ingredient transparency content works well",
    topic: "World Vegan Day: what plant-based and cruelty-free really mean",
  },
  {
    id: "guru-nanak-jayanti", name: "Guru Nanak Jayanti", fallbackDate: "11-24", resolveViaApi: true, apiNameVariants: ["guru nanak jayanti", "gurpurab"],
    category: "festival", suggestedAngle: "Compassion and community; purpose-driven brand story content resonates",
    topic: "Guru Nanak Jayanti: kindness, service and community",
  },
  {
    id: "singles-day", name: "Singles' Day (11.11)", fallbackDate: "11-11", resolveViaApi: false,
    category: "shopping", suggestedAngle: "Treat-yourself messaging; the 11.11 sale hook is globally recognised",
    topic: "11.11: a reminder to treat yourself",
  },
  {
    id: "childrens-day", name: "Children's Day", fallbackDate: "11-14", resolveViaApi: false,
    category: "awareness", suggestedAngle: "Nostalgia and joy; light-hearted content and kid-friendly gifting angles",
    topic: "Children's Day: the simple joys of being a kid",
    emoji: "🧒", content_angle: "Kids, nostalgia, playfulness, inner child",
    hashtags: ["#ChildrensDay", "#BalDiwas", "#InnerChild"], vibe: "entertaining",
  },
  {
    id: "black-friday", name: "Black Friday", fallbackDate: "11-28", resolveViaApi: false,
    category: "shopping", suggestedAngle: "Biggest discount window of the year — start your hype content 3 days early",
    topic: "Black Friday: how to shop smart and pick what you'll really use",
    emoji: "🛍️", content_angle: "Sale, offers, flash deals, urgency",
    hashtags: ["#BlackFriday", "#Sale", "#BlackFridaySale", "#Deals"], vibe: "sales",
  },

  // ── December ───────────────────────────────────────────────────────────
  {
    id: "cyber-monday", name: "Cyber Monday", fallbackDate: "12-01", resolveViaApi: false,
    emoji: "💻", content_angle: "Online deals, discount, digital shopping",
    hashtags: ["#CyberMonday", "#OnlineSale", "#Deals"], vibe: "sales",
  },
  {
    id: "christmas", name: "Christmas", fallbackDate: "12-25", resolveViaApi: false,
    category: "festival", suggestedAngle: "Gift-giving and gratitude; festive packaging and Christmas bundles convert well",
    topic: "Christmas gift ideas for everyone on your list",
    topicByNiche: {
      fashion: "Christmas party outfits: easy festive looks",
      beauty: "Festive beauty: simple Christmas party looks and self-care gift ideas",
      home: "Easy ways to make your home feel like Christmas",
      food: "Christmas treats to bake, share and gift",
    },
    emoji: "🎄", content_angle: "Gifting, celebration, joy, gratitude",
    hashtags: ["#Christmas", "#HappyChristmas", "#MerryChristmas", "#ChristmasGifts"], vibe: "festive",
  },
  {
    id: "new-year-eve", name: "New Year's Eve", fallbackDate: "12-31", resolveViaApi: false,
    category: "shopping", suggestedAngle: "Reflection and renewal — let your product be part of their next chapter",
    topic: "Saying goodbye to the year: small things worth carrying into the next one",
    emoji: "🥂", content_angle: "Year in review, celebration, gratitude, new goals",
    hashtags: ["#NewYearEve", "#NYE", "#YearInReview"], vibe: "inspirational",
  },
]

/** The post topic for an occasion: the brand's niche version if its niche
 * matches one, otherwise the general customer-facing topic. */
export function getOccasionTopic(
  occasion: { topic: string; topicByNiche?: FestivalCatalogEntry["topicByNiche"] },
  niche?: string | null,
): string
export function getOccasionTopic(
  occasion: Pick<FestivalCatalogEntry, "topic" | "topicByNiche">,
  niche?: string | null,
): string | undefined
export function getOccasionTopic(
  occasion: Pick<FestivalCatalogEntry, "topic" | "topicByNiche">,
  niche?: string | null,
): string | undefined {
  if (niche && occasion.topicByNiche) {
    for (const [key, pattern] of NICHE_KEYWORDS) {
      const nicheTopic = occasion.topicByNiche[key]
      if (nicheTopic && pattern.test(niche)) return nicheTopic
    }
  }
  return occasion.topic
}
