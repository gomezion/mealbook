// Text helpers: ingredient parsing, scaling, timers, aisles, and import parsers.

const UNICODE_FRACTIONS = {
  '½': 0.5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 0.25, '¾': 0.75, '⅕': 0.2, '⅖': 0.4,
  '⅗': 0.6, '⅘': 0.8, '⅙': 1 / 6, '⅚': 5 / 6, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875,
};
const FRAC_CHARS = Object.keys(UNICODE_FRACTIONS).join('');

// One number: "1", "1.5", "1/2", "½", "1 ½", "1 1/2", "1½"
const NUM = `(?:\\d+(?:\\.\\d+)?\\s*[${FRAC_CHARS}]|\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+(?:\\.\\d+)?|[${FRAC_CHARS}])`;
const QTY_RE = new RegExp(`^\\s*(~)?\\s*(${NUM})(?:\\s*(?:-|–|to)\\s*(${NUM}))?\\s*`);

export function parseNumber(s) {
  if (!s) return null;
  s = s.trim();
  let total = 0;
  const uni = s.match(new RegExp(`[${FRAC_CHARS}]`));
  if (uni) {
    total += UNICODE_FRACTIONS[uni[0]];
    s = s.replace(uni[0], '').trim();
    if (!s) return total;
  }
  const parts = s.split(/\s+/);
  for (const p of parts) {
    if (p.includes('/')) {
      const [a, b] = p.split('/').map(Number);
      if (b) total += a / b;
    } else if (p) total += parseFloat(p);
  }
  return isNaN(total) ? null : total;
}

const UNITS = {
  tsp: ['tsp', 'tsps', 'teaspoon', 'teaspoons'],
  tbsp: ['tbsp', 'tbsps', 'tbs', 'tablespoon', 'tablespoons', 'tbl', 'T'],
  cup: ['c', 'cup', 'cups'],
  oz: ['oz', 'ounce', 'ounces'],
  'fl oz': ['fl oz', 'fluid ounce', 'fluid ounces'],
  lb: ['lb', 'lbs', 'pound', 'pounds'],
  g: ['g', 'gram', 'grams'],
  kg: ['kg', 'kilogram', 'kilograms'],
  ml: ['ml', 'mL', 'milliliter', 'milliliters'],
  l: ['l', 'L', 'liter', 'liters', 'litre', 'litres'],
  qt: ['qt', 'quart', 'quarts'],
  pint: ['pint', 'pints', 'pt'],
  clove: ['clove', 'cloves'],
  can: ['can', 'cans'],
  jar: ['jar', 'jars'],
  bag: ['bag', 'bags'],
  box: ['box', 'boxes'],
  package: ['package', 'packages', 'pkg', 'packet', 'packets'],
  bunch: ['bunch', 'bunches'],
  head: ['head', 'heads'],
  sprig: ['sprig', 'sprigs'],
  slice: ['slice', 'slices'],
  stalk: ['stalk', 'stalks', 'rib', 'ribs'],
  stick: ['stick', 'sticks'],
  pinch: ['pinch', 'pinches'],
  dash: ['dash', 'dashes'],
  piece: ['piece', 'pieces'],
  handful: ['handful', 'handfuls'],
  splash: ['splash'],
};
const UNIT_LOOKUP = {};
for (const [k, list] of Object.entries(UNITS)) for (const u of list) UNIT_LOOKUP[u] = k;
const UNIT_WORDS = Object.values(UNITS).flat().sort((a, b) => b.length - a.length)
  .map((u) => u.replace(/ /g, '\\s+'));
const UNIT_RE = new RegExp(`^(${UNIT_WORDS.join('|')})\\.?(?=\\s|$|,)\\s*(?:of\\s+)?`);

/** Parse "1 ½ cup shredded cheddar" into {qty, qtyMax, unit, name, approx}. */
export function parseIngredient(line) {
  const raw = (line || '').trim();
  const res = { raw, qty: null, qtyMax: null, unit: '', name: raw, approx: false };
  const m = raw.match(QTY_RE);
  let rest = raw;
  if (m) {
    const q = parseNumber(m[2]);
    if (q != null) {
      res.qty = q;
      res.qtyMax = m[3] ? parseNumber(m[3]) : null;
      res.approx = !!m[1];
      rest = raw.slice(m[0].length);
      // "2x" style multipliers
      rest = rest.replace(/^x\s+/i, '');
    }
  }
  const u = rest.match(UNIT_RE);
  if (u && res.qty != null) {
    // Lowercase "t" is only a unit if followed by something (avoid "t" names)
    const key = UNIT_LOOKUP[u[1].replace(/\s+/g, ' ')] || UNIT_LOOKUP[u[1].toLowerCase()];
    if (key) {
      res.unit = key;
      rest = rest.slice(u[0].length);
    }
  }
  res.name = rest.trim();
  return res;
}

function niceFraction(n) {
  if (n == null) return '';
  const whole = Math.floor(n + 1e-9);
  const frac = n - whole;
  const options = [[0, ''], [1 / 8, '⅛'], [1 / 4, '¼'], [1 / 3, '⅓'], [3 / 8, '⅜'], [1 / 2, '½'],
    [5 / 8, '⅝'], [2 / 3, '⅔'], [3 / 4, '¾'], [7 / 8, '⅞'], [1, '']];
  let best = options[0];
  for (const o of options) if (Math.abs(o[0] - frac) < Math.abs(best[0] - frac)) best = o;
  if (Math.abs(best[0] - frac) > 0.04 && n < 10) {
    return String(Math.round(n * 100) / 100);
  }
  if (best[0] === 1) return String(whole + 1);
  if (n >= 10 && best[1] && best[0] !== 0.5) return String(Math.round(n));
  if (!best[1]) return String(whole);
  return whole ? `${whole} ${best[1]}` : best[1];
}
export { niceFraction as formatQty };

const UNIT_DISPLAY = { cup: ['cup', 'cups'], clove: ['clove', 'cloves'], can: ['can', 'cans'], jar: ['jar', 'jars'],
  bag: ['bag', 'bags'], box: ['box', 'boxes'], package: ['package', 'packages'], bunch: ['bunch', 'bunches'],
  head: ['head', 'heads'], sprig: ['sprig', 'sprigs'], slice: ['slice', 'slices'], stalk: ['stalk', 'stalks'],
  stick: ['stick', 'sticks'], pinch: ['pinch', 'pinches'], dash: ['dash', 'dashes'], piece: ['piece', 'pieces'],
  handful: ['handful', 'handfuls'], pint: ['pint', 'pints'], splash: ['splash', 'splashes'] };
export function unitLabel(unit, qty) {
  if (!unit) return '';
  const d = UNIT_DISPLAY[unit];
  if (d) return qty != null && qty > 1 ? d[1] : d[0];
  return unit;
}

/** Return the ingredient line with its amount scaled by factor. Lines without a number stay as they are. */
export function scaleLine(line, factor) {
  if (factor === 1) return line;
  const p = parseIngredient(line);
  if (p.qty == null) return line;
  const m = line.match(QTY_RE);
  let rest = line.slice(m[0].length).replace(/^x\s+/i, '× ');
  const q = niceFraction(p.qty * factor);
  const qm = p.qtyMax != null ? '-' + niceFraction(p.qtyMax * factor) : '';
  return `${p.approx ? '~' : ''}${q}${qm} ${rest}`.replace(/\s+/g, ' ').trim();
}

// ---------- Name normalization for matching pantry and combining groceries ----------
const DESCRIPTORS = new Set(('fresh freshly large lg small sm medium med big extra finely coarsely roughly thinly thickly ' +
  'chopped minced diced sliced shredded grated crushed peeled halved quartered cubed julienned trimmed rinsed drained ' +
  'softened melted cold warm room temp temperature packed loosely firmly lightly toasted cooked uncooked boneless skinless ' +
  'bone-in whole ground dried dry optional for serving garnish to taste about approx plus more divided organic ' +
  'unsalted salted kosher fine sea of a an the and or into in cut pieces piece bite sized size inch inches thin thick ' +
  'leftover frozen canned can cans jar package packages bag bags bunch head heads stalks stalk sprigs sprig ' +
  'cloves clove slices slice pinch handful splash dash lbs lb oz ml g c cup cups tbsp tsp').split(/\s+/));

function singular(w) {
  if (w.length <= 3) return w;
  if (/(ss|us|is)$/.test(w)) return w;
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(oes|ches|shes|xes)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}

/** "3 cloves garlic, minced (about 1 tbsp)" -> "garlic" */
export function normalizeName(name) {
  let s = (name || '').toLowerCase();
  s = s.replace(/\(.*?\)/g, ' ');
  s = s.split(/,| - | – |;/)[0];
  s = s.replace(/\bor\b.*$/, ' '); // "chicken broth or water" -> "chicken broth"
  s = s.replace(/[^a-z\s'-]/g, ' ');
  const words = s.split(/\s+/).filter((w) => w && !DESCRIPTORS.has(w) && !/^\d/.test(w));
  return words.map(singular).join(' ').trim();
}

/** Drop leading prep words for a shopping-list name: "roughly chopped kale" -> "kale". */
export function stripLeadingDescriptors(name) {
  const words = name.split(/\s+/);
  let i = 0;
  while (i < words.length - 1 && DESCRIPTORS.has(words[i].toLowerCase().replace(/[^a-z-]/g, ''))) i++;
  return words.slice(i).join(' ');
}

export function ingredientKey(line) {
  const p = parseIngredient(line);
  return normalizeName(p.name);
}

const ALWAYS_HAVE = new Set(['salt', 'pepper', 'black pepper', 'salt and pepper', 'water', 'ice', 'salt pepper',
  'kosher salt', 'ground black pepper', 'oil', 'boiling water', 'hot water', 'warm water', 'cooking spray']);
export function isAlwaysHave(key) {
  return ALWAYS_HAVE.has(key) || /^salt\b.*pepper$/.test(key) || key === '';
}

// Words that turn an item into a different product: "coconut milk" is not "milk".
const DIFFERENT_PRODUCT = new Set(('coconut peanut almond oat soy condensed evaporated sweetened sour heavy whipping brown ' +
  'powdered confectioner green sesame chili hot sweet rice tomato cream ice baby nut cashew corn maple fish oyster ' +
  'hoisin worcestershire bbq apple cider wine vinegar caesar ranch').split(' '));

/** Does a pantry item satisfy this ingredient? Exact name, or the same item with an extra describing word
 *  ("yellow onion" is satisfied by "onion"), but not a different product ("coconut milk" is not "milk"). */
export function pantryMatches(pantryKey, ingKey) {
  if (!pantryKey || !ingKey) return false;
  if (pantryKey === ingKey) return true;
  const endsWith = (long, short) => {
    if (!long.endsWith(' ' + short)) return false;
    const prefix = long.slice(0, -short.length - 1).split(' ');
    return !DIFFERENT_PRODUCT.has(prefix[prefix.length - 1]);
  };
  return endsWith(ingKey, pantryKey) || endsWith(pantryKey, ingKey);
}

// ---------- Aisles ----------
export const AISLES = ['Produce', 'Meat & Seafood', 'Dairy & Eggs', 'Bread & Bakery', 'Pantry & Canned',
  'Spices & Baking', 'International', 'Frozen', 'Drinks', 'Household & Other'];

const AISLE_WORDS = [
  ['Frozen', 'frozen,ice cream,cool whip,tendies,tenders,gnocchi'],
  ['Meat & Seafood', 'chicken,beef,pork,sausage,kielbasa,bacon,chorizo,turkey,ham,salmon,shrimp,fish fillet,steak,ground meat,lamb,tilapia,cod,tuna steak,brisket,ribs,prosciutto,pancetta,pepperoni,meatball,boston butt,shoulder,belly,chop'],
  ['Dairy & Eggs', 'milk,butter,cheese,cheddar,mozzarella,parmesan,parm,feta,ricotta,goat cheese,boursin,cream cheese,sour cream,yogurt,chobani,half and half,half-and-half,heavy cream,whipping cream,cream,egg,queso,monterey jack,gruyere,buttermilk,oaxaca,colby'],
  ['Bread & Bakery', 'bread,tortilla,bun,bagel,pita,naan,croissant,roll,pie crust,baguette,focaccia,english muffin'],
  ['International', 'fish sauce,soy sauce,tamari,curry paste,coconut milk,gochujang,gochugaru,kimchi,miso,sriracha,sesame oil,rice paper,rice noodle,udon,mung bean,hoisin,oyster sauce,chili crisp,rice vinegar,rice wine,mirin,tamarind,palm sugar,caldo,sazon,sazón,enchilada sauce,green chile,chipotle,salsa,tajin,chili garlic,wonton,panko,shrimp paste,galangal,lemongrass,dark soy,black soy'],
  ['Spices & Baking', 'flour,sugar,baking powder,baking soda,yeast,vanilla,extract,cinnamon,nutmeg,bay leaves,bay leaf,bay,paprika,cumin,oregano,thyme,basil leaves dried,dried,seasoning,powder,chili flake,red pepper flake,pepper flake,cayenne,turmeric,coriander seed,fennel seed,star anise,clove,bay leaf,cornstarch,corn starch,cocoa,chocolate chip,choccy,sprinkles,cream of tartar,salt,peppercorn,bouillon,better than bouillon,chicken powder,pumpkin pie spice,garam masala,sesame seed,cornmeal,bisquick,shortening,molasses,powdered sugar,brown sugar,honey,maple syrup,corn syrup,almond flour,oats'],
  ['Pantry & Canned', 'rice,pasta,spaghetti,macaroni,orzo,ditalini,pastina,noodle,farro,lentil,bean,tomato paste,crushed tomato,diced tomato,whole tomatoes,san marzano,canned,broth,stock,oil,vinegar,mustard,mayo,ketchup,bbq sauce,worcestershire,peanut butter,jam,jelly,nuts,walnut,pecan,pistachio,peanut,almond,sunflower seed,pumpkin seed,raisin,date,cranberries,crackers,graham,breadcrumbs,cornflakes,croutons,capers,pickle,olive,sun-dried,sundried,pudding mix,condensed milk,evaporated milk,chessmen,cookies,pumpkin puree,canned pumpkin,hot honey,glaze,dressing,coconut oil,cereal'],
  ['Produce', 'onion,garlic,shallot,scallion,green onion,leek,potato,carrot,celery,pepper,jalapeño,jalapeno,serrano,poblano,chile,chili,tomato,tomatillo,lettuce,romaine,arugula,spinach,kale,cabbage,bok choy,broccoli,cauliflower,zucchini,squash,cucumber,corn,okra,asparagus,brussels,brussel,mushroom,avocado,lemon,lime,orange,apple,banana,pear,berries,strawberr,blueberr,cherr,grape,peach,mango,pineapple,ginger,cilantro,parsley,basil,mint,dill,rosemary,chive,herb,sage,turmeric root,sweet potato,beet,radish,fennel,eggplant,peas,edamame,sprouts,coriander'],
  ['Drinks', 'wine,beer,rum,vodka,tequila,juice,soda,sparkling,coffee,tea,kombucha'],
];

export function guessAisle(name) {
  const s = (name || '').toLowerCase();
  // Specific overrides first
  if (/\b(dried|ground)\b/.test(s) && /(oregano|thyme|basil|rosemary|parsley|sage|ginger|cumin|coriander|mustard)/.test(s)) return 'Spices & Baking';
  if (/frozen/.test(s)) return 'Frozen';
  if (/(broth|stock)/.test(s)) return 'Pantry & Canned';
  if (/(coconut milk)/.test(s)) return 'International';
  if (/(peanut butter|almond butter)/.test(s)) return 'Pantry & Canned';
  if (/(butter|milk|cream)/.test(s) && !/(cream of tartar|condensed|evaporated|buttermilk biscuit)/.test(s)) return 'Dairy & Eggs';
  if (/(sauce|paste)/.test(s) && /(tomato)/.test(s)) return 'Pantry & Canned';
  if (/(canned|can of| can )/.test(s)) return 'Pantry & Canned';
  for (const [aisle, words] of AISLE_WORDS) {
    for (const w of words.split(',')) if (s.includes(w)) return aisle;
  }
  return 'Household & Other';
}

// ---------- Timers in steps ----------
const TIME_RE = /(\d+(?:\.\d+)?|[½¼¾])\s*(?:(?:-|–|to)\s*(\d+(?:\.\d+)?))?\s*(hours?|hrs?|h\b|minutes?|mins?|m\b|seconds?|secs?|s\b)/gi;
/** Find durations in a step: [{label, seconds, index, length}]. Uses the low end of a range. */
export function findTimers(text) {
  const out = [];
  let m;
  TIME_RE.lastIndex = 0;
  while ((m = TIME_RE.exec(text))) {
    const n = parseNumber(m[1]);
    if (!n) continue;
    const u = m[3].toLowerCase();
    let mult = 60;
    if (u.startsWith('h')) mult = 3600;
    else if (u.startsWith('s')) mult = 1;
    // Skip "350F" style, and things like "9 mins" inside temps are fine.
    const secs = Math.round(n * mult);
    if (secs < 5 || secs > 24 * 3600) continue;
    out.push({ label: m[0].trim(), seconds: secs, index: m.index, length: m[0].length });
  }
  return out;
}

export function formatDuration(secs) {
  secs = Math.max(0, Math.round(secs));
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

// ---------- Import: schema.org Recipe from a web page ----------
function isoDurationToText(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const m = iso.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!m) return '';
  const d = +m[1] || 0, h = (+m[2] || 0) + d * 24, mi = +m[3] || 0;
  if (!h && !mi) return '';
  return [h ? `${h} hr` : '', mi ? `${mi} min` : ''].filter(Boolean).join(' ');
}

function textOf(x) {
  if (x == null) return '';
  if (typeof x === 'string') return x;
  if (Array.isArray(x)) return x.map(textOf).filter(Boolean).join(', ');
  if (typeof x === 'object') return x.text || x.name || x['@value'] || x.url || '';
  return String(x);
}

function decodeEntities(s) {
  const t = document.createElement('textarea');
  t.innerHTML = s;
  return t.value.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

function flattenInstructions(ins) {
  const out = [];
  const walk = (x) => {
    if (!x) return;
    if (typeof x === 'string') {
      x.split(/\n+/).map((s) => decodeEntities(s)).filter(Boolean).forEach((s) => out.push(s));
    } else if (Array.isArray(x)) x.forEach(walk);
    else if (x['@type'] === 'HowToSection' || x.itemListElement) {
      if (x.name) out.push('## ' + decodeEntities(x.name));
      walk(x.itemListElement);
    } else if (x.text || x.name) out.push(decodeEntities(x.text || x.name));
  };
  walk(ins);
  return out;
}

function findRecipeNode(data) {
  const stack = [data];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n !== 'object') continue;
    if (Array.isArray(n)) { stack.push(...n); continue; }
    const t = n['@type'];
    if (t === 'Recipe' || (Array.isArray(t) && t.includes('Recipe'))) return n;
    if (n['@graph']) stack.push(n['@graph']);
    if (n.mainEntity) stack.push(n.mainEntity);
  }
  return null;
}

/** Parse a recipe page's HTML. Returns a partial recipe or null. */
export function recipeFromHtml(html, url) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let node = null;
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      node = findRecipeNode(JSON.parse(s.textContent.trim()));
    } catch (e) {
      // Some sites put several JSON objects or trailing commas in one tag; try a lenient cleanup.
      try { node = findRecipeNode(JSON.parse(s.textContent.trim().replace(/,\s*([}\]])/g, '$1'))); } catch (e2) { /* skip */ }
    }
    if (node) break;
  }
  if (!node) return null;
  let servings = 4;
  const y = Array.isArray(node.recipeYield) ? node.recipeYield.join(' ') : String(node.recipeYield || '');
  const ym = y.match(/\d+/);
  if (ym) servings = +ym[0];
  let image = node.image;
  if (Array.isArray(image)) image = image[0];
  if (image && typeof image === 'object') image = image.url;
  const tags = [];
  const kw = textOf(node.keywords);
  if (kw) kw.split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s.length < 25).slice(0, 6).forEach((t) => tags.push(t));
  const cuisine = textOf(node.recipeCuisine);
  if (cuisine) cuisine.split(',').forEach((c) => tags.push(c.trim().toLowerCase()));
  let site = '';
  try { site = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { /* ignore */ }
  return {
    title: decodeEntities(textOf(node.name)) || 'Imported recipe',
    source: site,
    url,
    category: guessCategory(textOf(node.recipeCategory) + ' ' + textOf(node.name)),
    tags: [...new Set(tags)],
    servings,
    time: isoDurationToText(node.totalTime) || isoDurationToText(node.cookTime),
    ingredients: (node.recipeIngredient || node.ingredients || []).map((s) => decodeEntities(String(s))).filter(Boolean),
    steps: flattenInstructions(node.recipeInstructions),
    notes: '',
    image: typeof image === 'string' ? image : '',
    origin: 'url',
  };
}

export const CATEGORIES = ['Breakfast', 'Soup/Stew', 'Main', 'Curry', 'Mexican', 'Asian', 'Pasta', 'Salad', 'Sides', 'Dessert', 'Drinks'];

export function guessCategory(text) {
  const s = (text || '').toLowerCase();
  const rules = [
    ['Dessert', /dessert|cake|cookie|brownie|pie\b|pudding|bars?\b|sweet|cheesecake/],
    ['Breakfast', /breakfast|brunch|pancake|waffle|muffin|oat/],
    ['Soup/Stew', /soup|stew|chili|chowder|pho|broth/],
    ['Curry', /curry|masala|tikka|korma|dal\b/],
    ['Mexican', /mexican|taco|enchilada|burrito|quesadilla|tex-mex|fajita|carnitas/],
    ['Asian', /asian|thai|chinese|japanese|korean|vietnamese|stir.?fry|teriyaki|ramen|udon/],
    ['Pasta', /pasta|spaghetti|noodle|lasagna|gnocchi|orzo|mac/],
    ['Salad', /salad|slaw/],
    ['Sides', /side|bread|roll|dip|sauce/],
    ['Drinks', /drink|cocktail|beverage|syrup|smoothie/],
  ];
  for (const [cat, re] of rules) if (re.test(s)) return cat;
  return 'Main';
}

// ---------- Import: pasted plain text ----------
/** Best-effort split of pasted recipe text into title/ingredients/steps. The user reviews it after. */
export function recipeFromText(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const nonEmpty = lines.filter(Boolean);
  const r = { title: nonEmpty[0] || 'New recipe', ingredients: [], steps: [], notes: '', tags: [], servings: 4, category: 'Main', source: '', url: '', time: '', origin: 'manual' };
  let mode = 'auto';
  for (const l of nonEmpty.slice(1)) {
    const low = l.toLowerCase().replace(/[:\s]+$/, '');
    if (/^(ingredients?)$/.test(low)) { mode = 'ing'; continue; }
    if (/^(instructions?|directions?|method|steps?|preparation)$/.test(low)) { mode = 'steps'; continue; }
    if (/^(notes?|tips?)$/.test(low)) { mode = 'notes'; continue; }
    const serves = l.match(/^(?:serves|servings|yield|makes)\s*:?\s*(\d+)/i);
    if (serves) { r.servings = +serves[1]; continue; }
    const cleaned = l.replace(/^[-•*▢□☐◦·]\s*/, '');
    const numbered = /^(\d+[.)]|step\s*\d+:?)\s+/i.test(l);
    if (mode === 'ing') r.ingredients.push(cleaned);
    else if (mode === 'steps') r.steps.push(cleaned.replace(/^(\d+[.)]|step\s*\d+:?)\s+/i, ''));
    else if (mode === 'notes') r.notes += (r.notes ? '\n' : '') + cleaned;
    else if (numbered) r.steps.push(l.replace(/^(\d+[.)]|step\s*\d+:?)\s+/i, ''));
    else if (parseIngredient(cleaned).qty != null || cleaned.length < 40) r.ingredients.push(cleaned);
    else r.steps.push(cleaned);
  }
  r.category = guessCategory(r.title);
  return r;
}

// ---------- Import: JSON pasted from Claude ----------
/** Accepts the documented format (see CLAUDE-IMPORT.md). Tolerates code fences and extra text around the JSON. */
export function parseClaudeImport(text) {
  let t = (text || '').trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  const start = t.search(/[[{]/);
  if (start < 0) throw new Error("I couldn't find any JSON in that text. Copy Claude's whole reply, including the { and } brackets.");
  t = t.slice(start);
  const endObj = t.lastIndexOf('}'), endArr = t.lastIndexOf(']');
  t = t.slice(0, Math.max(endObj, endArr) + 1);
  let data;
  try { data = JSON.parse(t); } catch (e) {
    try { data = JSON.parse(t.replace(/,\s*([}\]])/g, '$1').replace(/[“”]/g, '"')); } catch (e2) {
      throw new Error('That text is not valid JSON: ' + e.message);
    }
  }
  if (Array.isArray(data)) data = { recipes: data };
  else if (data.title && (data.ingredients || data.steps)) data = { recipes: [data] };
  const recipes = (data.recipes || data.ideas || data.meals || []).map((x) => normalizeImportedRecipe(x));
  const groceries = (data.groceries || data.shopping || data.shoppingList || []).map((g) => (
    typeof g === 'string' ? { name: g } : { name: g.name || g.item || '', qty: g.qty || g.amount || '', store: g.store || '', price: g.price ?? g.estPrice ?? null, forRecipe: g.forRecipe || g.recipe || '' }
  )).filter((g) => g.name);
  const pantryUpdate = data.pantry || data.pantryItems || [];
  const plan = (data.plan || data.weekPlan || []).filter((p) => p && (p.recipe || p.title));
  if (!recipes.length && !groceries.length && !pantryUpdate.length) throw new Error('No recipes, groceries or pantry items were found in that JSON.');
  return { recipes, groceries, pantry: pantryUpdate.map((p) => (typeof p === 'string' ? p : p.name)).filter(Boolean), plan, budget: data.budget || null, summary: data.summary || data.note || '' };
}

function normalizeImportedRecipe(x) {
  const asList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\n+/) : []).map((s) => (typeof s === 'string' ? s : textOf(s))).map((s) => s.trim()).filter(Boolean);
  const steps = asList(x.steps || x.instructions || x.directions).map((s) => s.replace(/^\d+[.)]\s+/, ''));
  return {
    title: x.title || x.name || 'Untitled idea',
    category: CATEGORIES.includes(x.category) ? x.category : guessCategory((x.category || '') + ' ' + (x.title || '')),
    tags: [...new Set([...(Array.isArray(x.tags) ? x.tags : String(x.tags || '').split(',')).map((t) => String(t).trim().toLowerCase()).filter(Boolean), 'claude idea'])],
    servings: parseInt(x.servings || x.serves, 10) || 4,
    time: x.time || x.totalTime || '',
    ingredients: asList(x.ingredients),
    steps,
    notes: [x.notes || x.description || '', x.whyItFits ? 'Why: ' + x.whyItFits : '', x.estCost != null ? `Estimated extra groceries: $${x.estCost}` : ''].filter(Boolean).join('\n'),
    source: x.source || 'Claude idea',
    url: x.url || '',
    origin: 'claude',
    toBuy: asList(x.toBuy || x.buy || x.extraGroceries),
  };
}
