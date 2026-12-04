/**
 * klatt-lf-synth — English Lexicon, Morphophonemic Inflection, Rule G2P & Pluggable External G2P Hook
 *
 * Provides:
 *  - Curated teaching & everyday `ENGLISH_LEXICON` (null-prototype frozen map)
 *  - Connected-speech `FUNCTION_WEAK_FORMS`
 *  - Pluggable external G2P / dictionary hook (`registerEnglishG2P` / `clearEnglishG2P` / `getEnglishG2P`)
 *  - Morphophonemic inflection analyzer (-es, -s, -ed, -ing), cardinal numbers, and rule-based fallback G2P
 */
export const ARPABET_VOWELS = new Set([
    'AA', 'AE', 'AH', 'AO', 'AW', 'AX', 'AXR', 'AY',
    'EH', 'ER', 'EY', 'IH', 'IX', 'IY', 'OW', 'OY', 'UH', 'UW',
]);
export const ARPABET_CONSONANTS = new Set([
    'P', 'B', 'T', 'D', 'K', 'G', 'CH', 'JH',
    'F', 'V', 'TH', 'DH', 'S', 'Z', 'SH', 'ZH', 'HH',
    'M', 'N', 'NG', 'L', 'L_DARK', 'R', 'W', 'Y', 'DX',
]);
function nullProtoStringMap(entries) {
    return Object.freeze(Object.assign(Object.create(null), entries));
}
// ---------------------------------------------------------------------------
// 1. Pluggable External English G2P / Dictionary Resolver Hook
// ---------------------------------------------------------------------------
let externalG2PResolver = null;
export function registerEnglishG2P(resolver) {
    externalG2PResolver = typeof resolver === 'function' ? resolver : null;
}
export function clearEnglishG2P() {
    externalG2PResolver = null;
}
export function getEnglishG2P() {
    return externalG2PResolver;
}
function isNonEmptyG2PResult(res) {
    if (typeof res === 'string') {
        return res.trim().length > 0;
    }
    if (Array.isArray(res)) {
        return res.some((tok) => typeof tok === 'string' && tok.trim().length > 0);
    }
    return false;
}
export function resolveExternalEnglishG2P(rawWord) {
    if (!externalG2PResolver)
        return null;
    const cleanWord = String(rawWord || '').replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, '');
    if (!cleanWord)
        return null;
    let res = externalG2PResolver(cleanWord);
    if (!isNonEmptyG2PResult(res)) {
        const lower = cleanWord.toLowerCase();
        if (lower !== cleanWord) {
            res = externalG2PResolver(lower);
        }
    }
    return isNonEmptyG2PResult(res) ? res : null;
}
// ---------------------------------------------------------------------------
// 2. Curated English Teaching & Core Everyday Lexicon (ARPAbet with Stress 0/1/2)
// ---------------------------------------------------------------------------
export const ENGLISH_LEXICON = nullProtoStringMap({
    // --- Stops, VOT, & Post-/s/ De-aspiration Minimal Pairs ---
    pat: 'P AE1 T',
    bat: 'B AE1 T',
    mat: 'M AE1 T',
    pie: 'P AY1',
    buy: 'B AY1',
    by: 'B AY1',
    bye: 'B AY1',
    spy: 'S P AY1',
    pin: 'P IH1 N',
    bin: 'B IH1 N',
    spin: 'S P IH1 N',
    peak: 'P IY1 K',
    beak: 'B IY1 K',
    speak: 'S P IY1 K',
    pill: 'P IH1 L',
    bill: 'B IH1 L',
    spill: 'S P IH1 L',
    tie: 'T AY1',
    die: 'D AY1',
    sty: 'S T AY1',
    top: 'T AA1 P',
    stop: 'S T AA1 P',
    tin: 'T IH1 N',
    din: 'D IH1 N',
    ten: 'T EH1 N',
    den: 'D EH1 N',
    time: 'T AY1 M',
    dime: 'D AY1 M',
    stay: 'S T EY1',
    day: 'D EY1',
    coat: 'K OW1 T',
    goat: 'G OW1 T',
    sky: 'S K AY1',
    key: 'K IY1',
    ski: 'S K IY1',
    kin: 'K IH1 N',
    skin: 'S K IH1 N',
    cool: 'K UW1 L',
    school: 'S K UW1 L',
    cold: 'K OW1 L D',
    gold: 'G OW1 L D',
    came: 'K EY1 M',
    game: 'G EY1 M',
    // --- Pre-fortis Clipping Minimal Pairs (Voiceless vs Voiced Coda) ---
    beat: 'B IY1 T',
    bead: 'B IY1 D',
    bit: 'B IH1 T',
    bid: 'B IH1 D',
    cap: 'K AE1 P',
    cab: 'K AE1 B',
    cup: 'K AH1 P',
    cub: 'K AH1 B',
    tap: 'T AE1 P',
    tab: 'T AE1 B',
    seat: 'S IY1 T',
    seed: 'S IY1 D',
    bet: 'B EH1 T',
    bed: 'B EH1 D',
    set: 'S EH1 T',
    said: 'S EH1 D',
    mate: 'M EY1 T',
    made: 'M EY1 D',
    late: 'L EY1 T',
    laid: 'L EY1 D',
    sight: 'S AY1 T',
    side: 'S AY1 D',
    white: 'W AY1 T',
    wide: 'W AY1 D',
    back: 'B AE1 K',
    bag: 'B AE1 G',
    dock: 'D AA1 K',
    dog: 'D AO1 G',
    lock: 'L AA1 K',
    log: 'L AO1 G',
    pick: 'P IH1 K',
    pig: 'P IH1 G',
    rope: 'R OW1 P',
    robe: 'R OW1 B',
    safe: 'S EY1 F',
    save: 'S EY1 V',
    leaf: 'L IY1 F',
    leave: 'L IY1 V',
    life: 'L AY1 F',
    live: 'L AY1 V',
    half: 'HH AE1 F',
    have: 'HH AE1 V',
    price: 'P R AY1 S',
    prize: 'P R AY1 Z',
    eyes: 'AY1 Z',
    peace: 'P IY1 S',
    peas: 'P IY1 Z',
    use: 'Y UW1 Z',
    // --- Interdental /θ, ð/ vs /s, z, ʃ, ʒ, f, v/ Fricative Contrasts ---
    think: 'TH IH1 NG K',
    sink: 'S IH1 NG K',
    fink: 'F IH1 NG K',
    zinc: 'Z IH1 NG K',
    thank: 'TH AE1 NG K',
    sank: 'S AE1 NG K',
    thin: 'TH IH1 N',
    shin: 'SH IH1 N',
    sin: 'S IH1 N',
    fin: 'F IH1 N',
    thick: 'TH IH1 K',
    sick: 'S IH1 K',
    thumb: 'TH AH1 M',
    sum: 'S AH1 M',
    some: 'S AH1 M',
    bath: 'B AE1 TH',
    bass: 'B AE1 S',
    path: 'P AE1 TH',
    pass: 'P AE1 S',
    math: 'M AE1 TH',
    mass: 'M AE1 S',
    mouth: 'M AW1 TH',
    mouse: 'M AW1 S',
    three: 'TH R IY1',
    free: 'F R IY1',
    tree: 'T R IY1',
    thought: 'TH AO1 T',
    taught: 'T AO1 T',
    fought: 'F AO1 T',
    this: 'DH IH1 S',
    dis: 'D IH1 S',
    zis: 'Z IH1 S',
    these: 'DH IY1 Z',
    that: 'DH AE1 T',
    sat: 'S AE1 T',
    vat: 'V AE1 T',
    chat: 'CH AE1 T',
    than: 'DH AE1 N',
    dan: 'D AE1 N',
    fan: 'F AE1 N',
    van: 'V AE1 N',
    pan: 'P AE1 N',
    man: 'M AE1 N',
    they: 'DH EY1',
    there: 'DH EH1 R',
    their: 'DH EH1 R',
    then: 'DH EH1 N',
    breathe: 'B R IY1 DH',
    breeze: 'B R IY1 Z',
    breath: 'B R EH1 TH',
    sip: 'S IH1 P',
    zip: 'Z IH1 P',
    ship: 'SH IH1 P',
    chip: 'CH IH1 P',
    tip: 'T IH1 P',
    dip: 'D IH1 P',
    lip: 'L IH1 P',
    rip: 'R IH1 P',
    sheep: 'SH IY1 P',
    cheap: 'CH IY1 P',
    jeep: 'JH IY1 P',
    deep: 'D IY1 P',
    keep: 'K IY1 P',
    sue: 'S UW1',
    zoo: 'Z UW1',
    shoe: 'SH UW1',
    chew: 'CH UW1',
    see: 'S IY1',
    sea: 'S IY1',
    she: 'SH IY1',
    fee: 'F IY1',
    tea: 'T IY1',
    fast: 'F AE1 S T',
    vast: 'V AE1 S T',
    fine: 'F AY1 N',
    vine: 'V AY1 N',
    fail: 'F EY1 L',
    veil: 'V EY1 L',
    vision: 'V IH1 ZH AH0 N',
    measure: 'M EH1 ZH ER0',
    pleasure: 'P L EH1 ZH ER0',
    usual: 'Y UW1 ZH UW0 AH0 L',
    beige: 'B EY1 ZH',
    // --- Liquid Triplet: /ɹ/ vs Clear /l/ vs Dark [ɫ] ---
    light: 'L AY1 T',
    right: 'R AY1 T',
    night: 'N AY1 T',
    fight: 'F AY1 T',
    might: 'M AY1 T',
    lice: 'L AY1 S',
    rice: 'R AY1 S',
    nice: 'N AY1 S',
    ice: 'AY1 S',
    mice: 'M AY1 S',
    lead: 'L IY1 D',
    read: 'R IY1 D',
    need: 'N IY1 D',
    feed: 'F IY1 D',
    speed: 'S P IY1 D',
    feel: 'F IY1 L',
    fill: 'F IH1 L',
    fell: 'F EH1 L',
    fall: 'F AO1 L',
    full: 'F UH1 L',
    fool: 'F UW1 L',
    pool: 'P UW1 L',
    pull: 'P UH1 L',
    pole: 'P OW1 L',
    pale: 'P EY1 L',
    peel: 'P IY1 L',
    milk: 'M IH1 L K',
    silk: 'S IH1 L K',
    ball: 'B AO1 L',
    call: 'K AO1 L',
    tall: 'T AO1 L',
    wall: 'W AO1 L',
    small: 'S M AO1 L',
    all: 'AO1 L',
    hall: 'HH AO1 L',
    bell: 'B EH1 L',
    tell: 'T EH1 L',
    well: 'W EH1 L',
    sell: 'S EH1 L',
    shell: 'SH EH1 L',
    hill: 'HH IH1 L',
    will: 'W IH1 L',
    still: 'S T IH1 L',
    mill: 'M IH1 L',
    girl: 'G ER1 L',
    world: 'W ER1 L D',
    pearl: 'P ER1 L',
    hold: 'HH OW1 L D',
    old: 'OW1 L D',
    told: 'T OW1 L D',
    clear: 'K L IH1 R',
    near: 'N IH1 R',
    hear: 'HH IH1 R',
    here: 'HH IH1 R',
    fear: 'F IH1 R',
    year: 'Y IH1 R',
    dear: 'D IH1 R',
    air: 'EH1 R',
    care: 'K EH1 R',
    share: 'SH EH1 R',
    pair: 'P EH1 R',
    fair: 'F EH1 R',
    star: 'S T AA1 R',
    car: 'K AA1 R',
    far: 'F AA1 R',
    hard: 'HH AA1 R D',
    dark: 'D AA1 R K',
    park: 'P AA1 R K',
    part: 'P AA1 R T',
    start: 'S T AA1 R T',
    art: 'AA1 R T',
    more: 'M AO1 R',
    door: 'D AO1 R',
    four: 'F AO1 R',
    floor: 'F L AO1 R',
    north: 'N AO1 R TH',
    red: 'R EH1 D',
    led: 'L EH1 D',
    road: 'R OW1 D',
    load: 'L OW1 D',
    rock: 'R AA1 K',
    long: 'L AO1 NG',
    wrong: 'R AO1 NG',
    // --- Full Vowel Space & Five Diphthongs ---
    bait: 'B EY1 T',
    but: 'B AH1 T',
    bot: 'B AA1 T',
    boot: 'B UW1 T',
    book: 'B UH1 K',
    boat: 'B OW1 T',
    bought: 'B AO1 T',
    bite: 'B AY1 T',
    bout: 'B AW1 T',
    boy: 'B OY1',
    heat: 'HH IY1 T',
    hit: 'HH IH1 T',
    hate: 'HH EY1 T',
    hat: 'HH AE1 T',
    hut: 'HH AH1 T',
    hot: 'HH AA1 T',
    hoot: 'HH UW1 T',
    hook: 'HH UH1 K',
    food: 'F UW1 D',
    foot: 'F UH1 T',
    luke: 'L UW1 K',
    look: 'L UH1 K',
    suit: 'S UW1 T',
    soot: 'S UH1 T',
    caught: 'K AO1 T',
    cot: 'K AA1 T',
    law: 'L AO1',
    low: 'L OW1',
    loud: 'L AW1 D',
    now: 'N AW1',
    how: 'HH AW1',
    house: 'HH AW1 S',
    out: 'AW1 T',
    down: 'D AW1 N',
    town: 'T AW1 N',
    sound: 'S AW1 N D',
    voice: 'V OY1 S',
    choice: 'CH OY1 S',
    noise: 'N OY1 Z',
    coin: 'K OY1 N',
    join: 'JH OY1 N',
    toy: 'T OY1',
    joy: 'JH OY1',
    point: 'P OY1 N T',
    oil: 'OY1 L',
    bird: 'B ER1 D',
    word: 'W ER1 D',
    work: 'W ER1 K',
    heard: 'HH ER1 D',
    turn: 'T ER1 N',
    learn: 'L ER1 N',
    burn: 'B ER1 N',
    first: 'F ER1 S T',
    nurse: 'N ER1 S',
    earth: 'ER1 TH',
    shirt: 'SH ER1 T',
    her: 'HH ER1',
    // --- Affricates & Nasals ---
    chin: 'CH IH1 N',
    gin: 'JH IH1 N',
    choke: 'CH OW1 K',
    joke: 'JH OW1 K',
    batch: 'B AE1 CH',
    badge: 'B AE1 JH',
    catch: 'K AE1 CH',
    rich: 'R IH1 CH',
    ridge: 'R IH1 JH',
    edge: 'EH1 JH',
    age: 'EY1 JH',
    page: 'P EY1 JH',
    stage: 'S T EY1 JH',
    large: 'L AA1 R JH',
    judge: 'JH AH1 JH',
    church: 'CH ER1 CH',
    watch: 'W AA1 CH',
    wash: 'W AA1 SH',
    choose: 'CH UW1 Z',
    juice: 'JH UW1 S',
    shoes: 'SH UW1 Z',
    ram: 'R AE1 M',
    ran: 'R AE1 N',
    rang: 'R AE1 NG',
    sun: 'S AH1 N',
    sung: 'S AH1 NG',
    sing: 'S IH1 NG',
    king: 'K IH1 NG',
    thing: 'TH IH1 NG',
    wing: 'W IH1 NG',
    fang: 'F AE1 NG',
    ban: 'B AE1 N',
    bang: 'B AE1 NG',
    song: 'S AO1 NG',
    strong: 'S T R AO1 NG',
    young: 'Y AH1 NG',
    spring: 'S P R IH1 NG',
    // --- Multi-Syllable Stress, Schwa Reduction & Connected Speech Showcase ---
    banana: 'B AH0 N AE1 N AH0',
    today: 'T AH0 D EY1',
    about: 'AH0 B AW1 T',
    support: 'S AH0 P AO1 R T',
    photograph: 'F OW1 T AH0 G R AE2 F',
    photography: 'F AH0 T AA1 G R AH0 F IY0',
    photographic: 'F OW2 T AH0 G R AE1 F IH0 K',
    university: 'Y UW2 N AH0 V ER1 S AH0 T IY0',
    computer: 'K AH0 M P Y UW1 T ER0',
    phonetics: 'F AH0 N EH1 T IH0 K S',
    phonetic: 'F AH0 N EH1 T IH0 K',
    synthesis: 'S IH1 N TH AH0 S IH0 S',
    practice: 'P R AE1 K T IH0 S',
    language: 'L AE1 NG G W IH0 JH',
    english: 'IH1 NG G L IH0 SH',
    hello: 'HH EH0 L OW1',
    good: 'G UH1 D',
    morning: 'M AO1 R N IH0 NG',
    you: 'Y UW1',
    your: 'Y AO1 R',
    weather: 'W EH1 DH ER0',
    meet: 'M IY1 T',
    great: 'G R EY1 T',
    speech: 'S P IY1 CH',
    studio: 'S T UW1 D IY0 OW0',
    model: 'M AA1 D AH0 L',
    human: 'HH Y UW1 M AH0 N',
    natural: 'N AE1 CH ER0 AH0 L',
    physical: 'F IH1 Z IH0 K AH0 L',
    acoustic: 'AH0 K UW1 S T IH0 K',
    resonance: 'R EH1 Z AH0 N AH0 N S',
    frequency: 'F R IY1 K W AH0 N S IY0',
    consonant: 'K AA1 N S AH0 N AH0 N T',
    vowel: 'V AW1 AH0 L',
    syllable: 'S IH1 L AH0 B AH0 L',
    sentence: 'S EH1 N T AH0 N S',
    accent: 'AE1 K S EH2 N T',
    rhythm: 'R IH1 DH AH0 M',
    contrast: 'K AA1 N T R AE2 S T',
    minimal: 'M IH1 N AH0 M AH0 L',
    listen: 'L IH1 S AH0 N',
    water: 'W AO1 T ER0',
    better: 'B EH1 T ER0',
    letter: 'L EH1 T ER0',
    little: 'L IH1 T AH0 L',
    people: 'P IY1 P AH0 L',
    apple: 'AE1 P AH0 L',
    simple: 'S IH1 M P AH0 L',
    important: 'IH0 M P AO1 R T AH0 N T',
    together: 'T AH0 G EH1 DH ER0',
    tomorrow: 'T AH0 M AA1 R OW2',
    beautiful: 'B Y UW1 T AH0 F AH0 L',
    wonderful: 'W AH1 N D ER0 F AH0 L',
    open: 'OW1 P AH0 N',
    close: 'K L OW1 S',
    front: 'F R AH1 N T',
    high: 'HH AY1',
    tense: 'T EH1 N S',
    lax: 'L AE1 K S',
    voiced: 'V OY1 S T',
    voiceless: 'V OY1 S L AH0 S',
    nasal: 'N EY1 Z AH0 L',
    lateral: 'L AE1 T ER0 AH0 L',
    science: 'S AY1 AH0 N S',
    music: 'M Y UW1 Z IH0 K',
    student: 'S T UW1 D AH0 N T',
    teacher: 'T IY1 CH ER0',
    lab: 'L AE1 B',
    // --- Common Function & Everyday Words ---
    i: 'AY1',
    me: 'M IY1',
    my: 'M AY1',
    we: 'W IY1',
    our: 'AW1 ER0',
    he: 'HH IY1',
    him: 'HH IH1 M',
    his: 'HH IH1 Z',
    it: 'IH1 T',
    its: 'IH1 T S',
    them: 'DH EH1 M',
    a: 'EY1',
    an: 'AE1 N',
    the: 'DH IY1',
    to: 'T UW1',
    two: 'T UW1',
    too: 'T UW1',
    of: 'AH1 V',
    in: 'IH1 N',
    on: 'AA1 N',
    at: 'AE1 T',
    for: 'F AO1 R',
    from: 'F R AH1 M',
    with: 'W IH1 DH',
    and: 'AE1 N D',
    or: 'AO1 R',
    as: 'AE1 Z',
    is: 'IH1 Z',
    are: 'AA1 R',
    was: 'W AA1 Z',
    were: 'W ER1',
    be: 'B IY1',
    can: 'K AE1 N',
    do: 'D UW1',
    not: 'N AA1 T',
    no: 'N OW1',
    yes: 'Y EH1 S',
    so: 'S OW1',
    very: 'V EH1 R IY0',
    just: 'JH AH1 S T',
    one: 'W AH1 N',
    five: 'F AY1 V',
    // --- Expanded Core Everyday Lexicon ---
    go: 'G OW1',
    going: 'G OW1 IH0 NG',
    what: 'W AH1 T',
    where: 'W EH1 R',
    when: 'W EH1 N',
    why: 'W AY1',
    who: 'HH UW1',
    want: 'W AA1 N T',
    ready: 'R EH1 D IY0',
    give: 'G IH1 V',
    love: 'L AH1 V',
    come: 'K AH1 M',
    done: 'D AH1 N',
    move: 'M UW1 V',
    know: 'N OW1',
    walk: 'W AO1 K',
    talk: 'T AO1 K',
    table: 'T EY1 B AX0 L',
    orange: 'AO1 R AX0 N JH',
    oranges: 'AO1 R AX0 N JH IH0 Z',
    mother: 'M AH1 DH AXR0',
    father: 'F AA1 DH AXR0',
    brother: 'B R AH1 DH AXR0',
    sister: 'S IH1 S T AXR0',
    would: 'W UH1 D',
    could: 'K UH1 D',
    should: 'SH UH1 D',
    though: 'DH OW1',
    through: 'TH R UW1',
    tough: 'T AH1 F',
    cough: 'K AO1 F',
    enough: 'IH0 N AH1 F',
    nation: 'N EY1 SH AX0 N',
    education: 'EH2 JH AX0 K EY1 SH AX0 N',
    information: 'IH2 N F AXR0 M EY1 SH AX0 N',
    doubt: 'D AW1 T',
    debt: 'D EH1 T',
    island: 'AY1 L AX0 N D',
    often: 'AO1 F AX0 N',
    friend: 'F R EH1 N D',
    apples: 'AE1 P AX0 L Z',
    constructor: 'K AX0 N S T R AH1 K T AXR0',
    apt: 'AE1 P T',
    act: 'AE1 K T',
    kept: 'K EH1 P T',
    football: 'F UH1 T B AO2 L',
    after: 'AE1 F T AXR0',
    again: 'AX0 G EH1 N',
    against: 'AX0 G EH1 N S T',
    also: 'AO1 L S OW0',
    always: 'AO1 L W EY2 Z',
    any: 'EH1 N IY0',
    because: 'B IH0 K AO1 Z',
    before: 'B IH0 F AO1 R',
    between: 'B IH0 T W IY1 N',
    both: 'B OW1 TH',
    child: 'CH AY1 L D',
    children: 'CH IH1 L D R AX0 N',
    city: 'S IH1 T IY0',
    country: 'K AH1 N T R IY0',
    different: 'D IH1 F AXR0 AX0 N T',
    does: 'D AH1 Z',
    each: 'IY1 CH',
    even: 'IY1 V AX0 N',
    every: 'EH1 V R IY0',
    family: 'F AE1 M AX0 L IY0',
    few: 'F Y UW1',
    find: 'F AY1 N D',
    get: 'G EH1 T',
    group: 'G R UW1 P',
    hand: 'HH AE1 N D',
    has: 'HH AE1 Z',
    had: 'HH AE1 D',
    into: 'IH1 N T UW0',
    kind: 'K AY1 N D',
    last: 'L AE1 S T',
    make: 'M EY1 K',
    many: 'M EH1 N IY0',
    may: 'M EY1',
    most: 'M OW1 S T',
    much: 'M AH1 CH',
    must: 'M AH1 S T',
    name: 'N EY1 M',
    never: 'N EH1 V AXR0',
    new: 'N UW1',
    next: 'N EH1 K S T',
    number: 'N AH1 M B AXR0',
    only: 'OW1 N L IY0',
    other: 'AH1 DH AXR0',
    over: 'OW1 V AXR0',
    own: 'OW1 N',
    place: 'P L EY1 S',
    put: 'P UH1 T',
    question: 'K W EH1 S CH AX0 N',
    same: 'S EY1 M',
    say: 'S EY1',
    seem: 'S IY1 M',
    something: 'S AH1 M TH IH0 NG',
    study: 'S T AH1 D IY0',
    such: 'S AH1 CH',
    take: 'T EY1 K',
    those: 'DH OW1 Z',
    under: 'AH1 N D AXR0',
    until: 'AX0 N T IH1 L',
    up: 'AH1 P',
    way: 'W EY1',
    which: 'W IH1 CH',
    while: 'W AY1 L',
    without: 'W IH0 DH AW1 T',
    woman: 'W UH1 M AX0 N',
    women: 'W IH1 M AX0 N',
    write: 'R AY1 T',
    zero: 'Z IH1 R OW0',
});
export const FUNCTION_WEAK_FORMS = nullProtoStringMap({
    a: 'AX0',
    an: 'AX0 N',
    the: 'DH AX0',
    to: 'T AX0',
    of: 'AX0 V',
    and: 'AX0 N D',
    for: 'F AXR0',
    from: 'F R AX0 M',
    at: 'AE0 T',
    in: 'IH0 N',
    is: 'IH0 Z',
    was: 'W AX0 Z',
    are: 'AXR0',
    were: 'W AXR0',
    can: 'K AX0 N',
    or: 'AXR0',
    as: 'AX0 Z',
    with: 'W IH0 DH',
    you: 'Y UW0',
    your: 'Y AXR0',
});
// ---------------------------------------------------------------------------
// 3. Cardinal Numbers, Morphophonemic Inflections & Rule-Based Fallback G2P
// ---------------------------------------------------------------------------
const EN_NUM_ONES = [
    'Z IH1 R OW0', 'W AH1 N', 'T UW1', 'TH R IY1', 'F AO1 R',
    'F AY1 V', 'S IH1 K S', 'S EH1 V AX0 N', 'EY1 T', 'N AY1 N',
    'T EH1 N', 'IH0 L EH1 V AX0 N', 'T W EH1 L V', 'TH ER1 T IY1 N',
    'F AO1 R T IY1 N', 'F IH0 F T IY1 N', 'S IH0 K S T IY1 N',
    'S EH1 V AX0 N T IY1 N', 'EY0 T IY1 N', 'N AY0 N T IY1 N',
];
const EN_NUM_TENS = [
    '', '', 'T W EH1 N T IY0', 'TH ER1 T IY0', 'F AO1 R T IY0',
    'F IH1 F T IY0', 'S IH1 K S T IY0', 'S EH1 V AX0 N T IY0',
    'EY1 T IY0', 'N AY1 N T IY0',
];
export function englishNumberToArpabet(numStr) {
    const digits = String(numStr || '').replace(/[^0-9]/g, '');
    if (!digits)
        return '';
    if (digits.length > 4 || (digits.length > 1 && digits.startsWith('0'))) {
        return Array.from(digits)
            .map((d) => EN_NUM_ONES[Number(d)])
            .join(' ');
    }
    const n = Number(digits);
    if (!Number.isFinite(n) || n < 0)
        return '';
    if (n < 20)
        return EN_NUM_ONES[n];
    if (n < 100) {
        const t = Math.floor(n / 10);
        const o = n % 10;
        return o === 0 ? EN_NUM_TENS[t] : `${EN_NUM_TENS[t]} ${EN_NUM_ONES[o]}`;
    }
    if (n < 1000) {
        const h = Math.floor(n / 100);
        const rem = n % 100;
        const head = `${EN_NUM_ONES[h]} HH AH1 N D R AX0 D`;
        return rem === 0 ? head : `${head} ${englishNumberToArpabet(String(rem))}`;
    }
    const th = Math.floor(n / 1000);
    const rem = n % 1000;
    const head = `${EN_NUM_ONES[th]} TH AW1 Z AX0 N D`;
    return rem === 0 ? head : `${head} ${englishNumberToArpabet(String(rem))}`;
}
const DIGRAPHS = [
    ['tch', ['CH']],
    ['dge', ['JH']],
    ['igh', ['AY1']],
    ['eigh', ['EY1']],
    ['ough', ['AO1']],
    ['tion', ['SH', 'AX0', 'N']],
    ['sion', ['ZH', 'AX0', 'N']],
    ['ture', ['CH', 'AXR0']],
    ['sh', ['SH']],
    ['ch', ['CH']],
    ['th', ['TH']],
    ['ph', ['F']],
    ['wh', ['W']],
    ['qu', ['K', 'W']],
    ['ck', ['K']],
    ['ng', ['NG']],
    ['nk', ['NG', 'K']],
    ['kn', ['N']],
    ['wr', ['R']],
    ['ee', ['IY1']],
    ['ea', ['IY1']],
    ['oo', ['UW1']],
    ['ai', ['EY1']],
    ['ay', ['EY1']],
    ['oa', ['OW1']],
    ['oi', ['OY1']],
    ['oy', ['OY1']],
    ['ou', ['AW1']],
    ['ow', ['AW1']],
    ['au', ['AO1']],
    ['aw', ['AO1']],
    ['ar', ['AA1', 'R']],
    ['or', ['AO1', 'R']],
    ['er', ['ER1']],
    ['ir', ['ER1']],
    ['ur', ['ER1']],
];
export function fallbackEnglishWordToArpabet(rawWord) {
    const trimmedRaw = String(rawWord || '').trim();
    if (/^\d+$/.test(trimmedRaw)) {
        return englishNumberToArpabet(trimmedRaw);
    }
    const w = trimmedRaw.toLowerCase().replace(/[^a-z']/g, '');
    if (!w)
        return '';
    const cleanW = w.replace(/'s$/, 's');
    if (Object.hasOwn(ENGLISH_LEXICON, cleanW))
        return ENGLISH_LEXICON[cleanW];
    if (cleanW.length > 3 && cleanW.endsWith('es')) {
        const stem1 = cleanW.slice(0, -2);
        const stem2 = cleanW.slice(0, -1);
        if (Object.hasOwn(ENGLISH_LEXICON, stem1) && /(SH|CH|S|Z|ZH|JH)$/.test(ENGLISH_LEXICON[stem1])) {
            return `${ENGLISH_LEXICON[stem1]} IH0 Z`;
        }
        if (Object.hasOwn(ENGLISH_LEXICON, stem2)) {
            const baseArpa = ENGLISH_LEXICON[stem2];
            if (/(SH|CH|S|Z|ZH|JH)$/.test(baseArpa))
                return `${baseArpa} IH0 Z`;
            if (/(P|T|K|F|TH)$/.test(baseArpa))
                return `${baseArpa} S`;
            return `${baseArpa} Z`;
        }
    }
    if (cleanW.length > 2 && cleanW.endsWith('s') && !cleanW.endsWith('ss')) {
        const stem = cleanW.slice(0, -1);
        if (Object.hasOwn(ENGLISH_LEXICON, stem)) {
            const baseArpa = ENGLISH_LEXICON[stem];
            if (/(SH|CH|S|Z|ZH|JH)$/.test(baseArpa))
                return `${baseArpa} IH0 Z`;
            if (/(P|T|K|F|TH)$/.test(baseArpa))
                return `${baseArpa} S`;
            return `${baseArpa} Z`;
        }
    }
    if (cleanW.length > 3 && cleanW.endsWith('ed')) {
        const stem = cleanW.slice(0, -2);
        const stemE = cleanW.slice(0, -1);
        const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
            ? ENGLISH_LEXICON[stem]
            : Object.hasOwn(ENGLISH_LEXICON, stemE)
                ? ENGLISH_LEXICON[stemE]
                : null;
        if (baseArpa) {
            if (/(T|D)$/.test(baseArpa))
                return `${baseArpa} IH0 D`;
            if (/(P|K|F|TH|S|SH|CH)$/.test(baseArpa))
                return `${baseArpa} T`;
            return `${baseArpa} D`;
        }
    }
    if (cleanW.length > 4 && cleanW.endsWith('ing')) {
        const stem = cleanW.slice(0, -3);
        const stemE = `${stem}e`;
        const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
            ? ENGLISH_LEXICON[stem]
            : Object.hasOwn(ENGLISH_LEXICON, stemE)
                ? ENGLISH_LEXICON[stemE]
                : null;
        if (baseArpa)
            return `${baseArpa} IH0 NG`;
    }
    const phones = [];
    const hasSyllabicLe = cleanW.length >= 4 && /[bptdgkfvzc]le$/.test(cleanW);
    const hasNgeEnding = cleanW.length >= 4 && /nge$/.test(cleanW);
    const hasConsSilentE = !hasSyllabicLe &&
        !hasNgeEnding &&
        cleanW.length >= 4 &&
        cleanW.endsWith('e') &&
        !cleanW.endsWith('ee') &&
        !cleanW.endsWith('ie') &&
        !cleanW.endsWith('ye') &&
        /[aeiouy]/.test(cleanW.slice(0, -1));
    const hasMagicE = !hasSyllabicLe &&
        !hasNgeEnding &&
        cleanW.length >= 4 &&
        cleanW.endsWith('e') &&
        !cleanW.endsWith('ee') &&
        /[aeiouy][^aeiouy]e$/.test(cleanW);
    let scanLen = cleanW.length;
    let trailingSuffixPhones = null;
    if (hasSyllabicLe) {
        scanLen = cleanW.length - 2;
        trailingSuffixPhones = ['AX0', 'L'];
    }
    else if (hasNgeEnding) {
        scanLen = cleanW.length - 3;
        trailingSuffixPhones = ['N', 'JH'];
    }
    else if (hasMagicE || hasConsSilentE) {
        scanLen = cleanW.length - 1;
    }
    let tionStartPhoneIdx = -1;
    let i = 0;
    while (i < scanLen) {
        let hit = false;
        for (const [dg, out] of DIGRAPHS) {
            const extraAllow = dg === 'dge' || dg === 'ture' ? 1 : 0;
            if (cleanW.startsWith(dg, i) && i + dg.length <= scanLen + extraAllow) {
                if (dg === 'tion' || dg === 'sion') {
                    tionStartPhoneIdx = phones.length;
                }
                phones.push(...out);
                i += dg.length;
                hit = true;
                break;
            }
        }
        if (hit)
            continue;
        const ch = cleanW[i];
        if (!'aeiouy'.includes(ch) && i + 1 < scanLen && cleanW[i + 1] === ch) {
            i++;
            continue;
        }
        const isOpenBeforeSyllabicLe = hasSyllabicLe &&
            i === scanLen - 2 &&
            (i === 0 || !'aeiouy'.includes(cleanW[i - 1])) &&
            !'aeiouy'.includes(cleanW[i + 1]);
        const isLastVowelBeforeMagicE = (hasMagicE && i === scanLen - 2) || isOpenBeforeSyllabicLe;
        switch (ch) {
            case 'a':
                phones.push(isLastVowelBeforeMagicE ? 'EY1' : 'AE1');
                break;
            case 'e':
                phones.push(isLastVowelBeforeMagicE ? 'IY1' : 'EH1');
                break;
            case 'i':
                phones.push(isLastVowelBeforeMagicE ? 'AY1' : 'IH1');
                break;
            case 'o':
                phones.push(isLastVowelBeforeMagicE ? 'OW1' : 'AA1');
                break;
            case 'u':
                phones.push(isLastVowelBeforeMagicE ? 'UW1' : 'AH1');
                break;
            case 'y':
                phones.push(i === 0 ? 'Y' : i === cleanW.length - 1 && cleanW.length > 3 ? 'IY0' : 'AY1');
                break;
            case 'b':
                phones.push('B');
                break;
            case 'c':
                phones.push(i + 1 < cleanW.length && 'eiy'.includes(cleanW[i + 1]) ? 'S' : 'K');
                break;
            case 'd':
                phones.push('D');
                break;
            case 'f':
                phones.push('F');
                break;
            case 'g':
                phones.push(i + 1 < cleanW.length &&
                    'eiy'.includes(cleanW[i + 1]) &&
                    (hasConsSilentE || hasMagicE) &&
                    i === scanLen - 1
                    ? 'JH'
                    : 'G');
                break;
            case 'h':
                phones.push('HH');
                break;
            case 'j':
                phones.push('JH');
                break;
            case 'k':
                phones.push('K');
                break;
            case 'l':
                phones.push('L');
                break;
            case 'm':
                phones.push('M');
                break;
            case 'n':
                phones.push('N');
                break;
            case 'p':
                phones.push('P');
                break;
            case 'r':
                phones.push('R');
                break;
            case 's':
                phones.push('S');
                break;
            case 't':
                phones.push('T');
                break;
            case 'v':
                phones.push('V');
                break;
            case 'w':
                phones.push('W');
                break;
            case 'x':
                phones.push('K', 'S');
                break;
            case 'z':
                phones.push('Z');
                break;
            default: break;
        }
        i++;
    }
    if (trailingSuffixPhones) {
        phones.push(...trailingSuffixPhones);
    }
    // Assign primary stress: for -tion/-sion words, stress the syllable immediately preceding -tion/-sion
    if (tionStartPhoneIdx > 0) {
        let penultVowelIdx = -1;
        for (let k = tionStartPhoneIdx - 1; k >= 0; k--) {
            if (/[012]$/.test(phones[k])) {
                penultVowelIdx = k;
                break;
            }
        }
        if (penultVowelIdx >= 0) {
            const pBase = phones[penultVowelIdx].slice(0, -1);
            phones[penultVowelIdx] = pBase === 'AE' ? 'EY1' : `${pBase}1`;
            let seenEarlier = false;
            for (let k = 0; k < phones.length; k++) {
                if (k === penultVowelIdx)
                    continue;
                if (/[12]$/.test(phones[k])) {
                    const vBase = phones[k].slice(0, -1);
                    if (!seenEarlier && k < penultVowelIdx - 1) {
                        phones[k] = `${vBase}2`;
                        seenEarlier = true;
                    }
                    else {
                        phones[k] =
                            vBase === 'ER'
                                ? 'AXR0'
                                : vBase === 'AE' || vBase === 'AA' || vBase === 'AH'
                                    ? 'AX0'
                                    : `${vBase}0`;
                    }
                }
            }
        }
    }
    else {
        let seenPrimary = false;
        for (let k = 0; k < phones.length; k++) {
            if (/1$/.test(phones[k])) {
                if (!seenPrimary) {
                    seenPrimary = true;
                }
                else {
                    const vBase = phones[k].slice(0, -1);
                    phones[k] =
                        vBase === 'ER'
                            ? 'AXR0'
                            : vBase === 'AE' || vBase === 'AA' || vBase === 'AH'
                                ? 'AX0'
                                : `${vBase}0`;
                }
            }
        }
    }
    if (phones.length === 0)
        return '';
    if (phones.every((p) => !/[012]$/.test(p))) {
        phones.push('AX0');
    }
    return phones.join(' ');
}
