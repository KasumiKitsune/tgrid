/**
 * klatt-lf-synth — English Lexicon, Morphophonemic Inflection, Rule G2P & Pluggable External G2P Hook
 *
 * Provides:
 *  - Curated teaching, high-frequency everyday & irregular `ENGLISH_LEXICON` (null-prototype frozen map)
 *  - Connected-speech `FUNCTION_WEAK_FORMS` & `CLAUSE_FINAL_ENCLITIC_PRONOUNS`
 *  - Pluggable external G2P / dictionary hook (`registerEnglishG2P` / `clearEnglishG2P` / `getEnglishG2P`)
 *  - Morphophonemic inflection/derivation analyzer, cardinal numbers, and enhanced orthographic fallback G2P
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
    math: 'M AE1 TH',
    mass: 'M AE1 S',
    mouth: 'M AW1 TH',
    mouse: 'M AW1 S',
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
    // --- Multi-Syllable Stress, Schwa Reduction, Alveolar Flaps (DX) & Connected Speech ---
    banana: 'B AH0 N AE1 N AH0',
    today: 'T AH0 D EY1',
    about: 'AH0 B AW1 T',
    support: 'S AH0 P AO1 R T',
    university: 'Y UW2 N AH0 V ER1 S IH0 DX IY0',
    computer: 'K AH0 M P Y UW1 DX AXR0',
    phonetics: 'F AH0 N EH1 T IH0 K S',
    phonetic: 'F AH0 N EH1 T IH0 K',
    synthesis: 'S IH1 N TH AH0 S IH0 S',
    practice: 'P R AE1 K T IH0 S',
    language: 'L AE1 NG G W IH0 JH',
    english: 'IH1 NG G L IH0 SH',
    hello: 'HH EH0 L OW1',
    hellos: 'HH AH0 L OW1 Z',
    good: 'G UH1 D',
    you: 'Y UW1',
    your: 'Y AO1 R',
    weather: 'W EH1 DH AXR0',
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
    water: 'W AO1 DX AXR0',
    better: 'B EH1 DX AXR0',
    letter: 'L EH1 DX AXR0',
    little: 'L IH1 DX AX0 L',
    city: 'S IH1 DX IY0',
    people: 'P IY1 P AH0 L',
    apple: 'AE1 P AH0 L',
    simple: 'S IH1 M P AH0 L',
    important: 'IH0 M P AO1 R T AH0 N T',
    together: 'T AH0 G EH1 DH AXR0',
    beautiful: 'B Y UW1 DX AH0 F AH0 L',
    wonderful: 'W AH1 N D AXR0 F AH0 L',
    open: 'OW1 P AH0 N',
    close: 'K L OW1 S',
    front: 'F R AH1 N T',
    high: 'HH AY1',
    tense: 'T EH1 N S',
    lax: 'L AE1 K S',
    voiced: 'V OY1 S T',
    voiceless: 'V OY1 S L AH0 S',
    nasal: 'N EY1 Z AH0 L',
    lateral: 'L AE1 DX AXR0 AH0 L',
    music: 'M Y UW1 Z IH0 K',
    student: 'S T UW1 D AH0 N T',
    teacher: 'T IY1 CH AXR0',
    lab: 'L AE1 B',
    // --- Common Function & Everyday Citation Forms ---
    i: 'AY1',
    me: 'M IY1',
    my: 'M AY1',
    mine: 'M AY1 N',
    we: 'W IY1',
    us: 'AH1 S',
    our: 'AW1 AXR0',
    ours: 'AW1 AXR0 Z',
    he: 'HH IY1',
    him: 'HH IH1 M',
    his: 'HH IH1 Z',
    hers: 'HH ER1 Z',
    it: 'IH1 T',
    its: 'IH1 T S',
    them: 'DH EH1 M',
    theirs: 'DH EH1 R Z',
    yours: 'Y AO1 R Z',
    a: 'EY1',
    an: 'AE1 N',
    the: 'DH IY1',
    to: 'T UW1',
    two: 'T UW1',
    too: 'T UW1',
    of: 'AH1 V',
    off: 'AO1 F',
    in: 'IH1 N',
    on: 'AA1 N',
    at: 'AE1 T',
    for: 'F AO1 R',
    from: 'F R AH1 M',
    with: 'W IH1 DH',
    and: 'AE1 N D',
    or: 'AO1 R',
    as: 'AE1 Z',
    if: 'IH1 F',
    am: 'AE1 M',
    is: 'IH1 Z',
    are: 'AA1 R',
    was: 'W AA1 Z',
    were: 'W ER1',
    be: 'B IY1',
    been: 'B IH1 N',
    being: 'B IY1 IH0 NG',
    can: 'K AE1 N',
    do: 'D UW1',
    did: 'D IH1 D',
    not: 'N AA1 T',
    no: 'N OW1',
    yes: 'Y EH1 S',
    so: 'S OW1',
    very: 'V EH1 R IY0',
    just: 'JH AH1 S T',
    one: 'W AH1 N',
    once: 'W AH1 N S',
    five: 'F AY1 V',
    // --- Core Everyday Lexicon ---
    go: 'G OW1',
    going: 'G OW1 IH0 NG',
    gone: 'G AO1 N',
    went: 'W EH1 N T',
    what: 'W AH1 T',
    where: 'W EH1 R',
    when: 'W EH1 N',
    why: 'W AY1',
    who: 'HH UW1',
    whom: 'HH UW1 M',
    whose: 'HH UW1 Z',
    want: 'W AA1 N T',
    ready: 'R EH1 D IY0',
    give: 'G IH1 V',
    given: 'G IH1 V AX0 N',
    gave: 'G EY1 V',
    love: 'L AH1 V',
    come: 'K AH1 M',
    done: 'D AH1 N',
    move: 'M UW1 V',
    know: 'N OW1',
    knew: 'N UW1',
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
    shall: 'SH AE1 L',
    though: 'DH OW1',
    although: 'AO0 L DH OW1',
    through: 'TH R UW1',
    throughout: 'TH R UW0 AW1 T',
    tough: 'T AH1 F',
    rough: 'R AH1 F',
    cough: 'K AO1 F',
    laugh: 'L AE1 F',
    enough: 'IH0 N AH1 F',
    nation: 'N EY1 SH AX0 N',
    education: 'EH2 JH AX0 K EY1 SH AX0 N',
    information: 'IH2 N F AXR0 M EY1 SH AX0 N',
    doubt: 'D AW1 T',
    debt: 'D EH1 T',
    subtle: 'S AH1 DX AX0 L',
    island: 'AY1 L AX0 N D',
    aisle: 'AY1 L',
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
    anything: 'EH1 N IY0 TH IH2 NG',
    anyone: 'EH1 N IY0 W AH2 N',
    nothing: 'N AH1 TH IH0 NG',
    everything: 'EH1 V R IY0 TH IH2 NG',
    everyone: 'EH1 V R IY0 W AH2 N',
    someone: 'S AH1 M W AH2 N',
    because: 'B IH0 K AO1 Z',
    before: 'B IH0 F AO1 R',
    between: 'B IH0 T W IY1 N',
    beyond: 'B IH0 Y AA1 N D',
    behind: 'B IH0 HH AY1 N D',
    both: 'B OW1 TH',
    child: 'CH AY1 L D',
    children: 'CH IH1 L D R AX0 N',
    country: 'K AH1 N T R IY0',
    different: 'D IH1 F AXR0 AX0 N T',
    difference: 'D IH1 F AXR0 AX0 N S',
    does: 'D AH1 Z',
    each: 'IY1 CH',
    even: 'IY1 V AX0 N',
    family: 'F AE1 M AX0 L IY0',
    few: 'F Y UW1',
    find: 'F AY1 N D',
    found: 'F AW1 N D',
    get: 'G EH1 T',
    got: 'G AA1 T',
    getting: 'G EH1 DX IH0 NG',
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
    news: 'N UW1 Z',
    next: 'N EH1 K S T',
    number: 'N AH1 M B AXR0',
    only: 'OW1 N L IY0',
    other: 'AH1 DH AXR0',
    another: 'AH0 N AH1 DH AXR0',
    over: 'OW1 V AXR0',
    place: 'P L EY1 S',
    put: 'P UH1 T',
    putting: 'P UH1 DX IH0 NG',
    question: 'K W EH1 S CH AX0 N',
    same: 'S EY1 M',
    say: 'S EY1',
    says: 'S EH1 Z',
    seem: 'S IY1 M',
    something: 'S AH1 M TH IH0 NG',
    sometimes: 'S AH1 M T AY2 M Z',
    study: 'S T AH1 D IY0',
    such: 'S AH1 CH',
    take: 'T EY1 K',
    taken: 'T EY1 K AX0 N',
    took: 'T UH1 K',
    those: 'DH OW1 Z',
    under: 'AH1 N D AXR0',
    until: 'AX0 N T IH1 L',
    up: 'AH1 P',
    upon: 'AH0 P AA1 N',
    way: 'W EY1',
    which: 'W IH1 CH',
    while: 'W AY1 L',
    woman: 'W UH1 M AX0 N',
    women: 'W IH1 M AX0 N',
    write: 'R AY1 T',
    wrote: 'R OW1 T',
    written: 'R IH1 T AX0 N',
    writing: 'R AY1 DX IH0 NG',
    zero: 'Z IH1 R OW0',
    // --- Newly Expanded High-Frequency Everyday & Irregular Orthography Words ---
    nature: 'N EY1 CH AXR0',
    future: 'F Y UW1 CH AXR0',
    picture: 'P IH1 K CH AXR0',
    culture: 'K AH1 L CH AXR0',
    structure: 'S T R AH1 K CH AXR0',
    feature: 'F IY1 CH AXR0',
    century: 'S EH1 N CH AXR0 IY0',
    adventure: 'AE0 D V EH1 N CH AXR0',
    temperature: 'T EH1 M P R AH0 CH AXR0',
    literature: 'L IH1 DX AXR0 AH0 CH AXR0',
    furniture: 'F ER1 N IH0 CH AXR0',
    creature: 'K R IY1 CH AXR0',
    comfortable: 'K AH1 M F AXR0 T AH0 B AX0 L',
    uncomfortable: 'AH0 N K AH1 M F AXR0 T AH0 B AX0 L',
    vegetable: 'V EH1 JH T AH0 B AX0 L',
    available: 'AH0 V EY1 L AH0 B AX0 L',
    possible: 'P AA1 S AH0 B AX0 L',
    impossible: 'IH2 M P AA1 S AH0 B AX0 L',
    probable: 'P R AA1 B AH0 B AX0 L',
    capable: 'K EY1 P AH0 B AX0 L',
    valuable: 'V AE1 L Y AH0 B AX0 L',
    system: 'S IH1 S T AX0 M',
    problem: 'P R AA1 B L AX0 M',
    item: 'AY1 DX AX0 M',
    idea: 'AY0 D IY1 AH0',
    ideal: 'AY0 D IY1 AX0 L',
    area: 'EH1 R IY0 AH0',
    real: 'R IY1 L',
    really: 'R IH1 L IY0',
    reality: 'R IY0 AE1 L IH0 DX IY0',
    actual: 'AE1 K CH UW0 AX0 L',
    actually: 'AE1 K CH UW0 AH0 L IY0',
    usually: 'Y UW1 ZH UW0 AH0 L IY0',
    visual: 'V IH1 ZH UW0 AX0 L',
    casual: 'K AE1 ZH UW0 AX0 L',
    individual: 'IH2 N D AH0 V IH1 JH UW0 AX0 L',
    gradual: 'G R AE1 JH UW0 AX0 L',
    choir: 'K W AY1 AXR0',
    colonel: 'K ER1 N AX0 L',
    kernel: 'K ER1 N AX0 L',
    queue: 'K Y UW1',
    yacht: 'Y AA1 T',
    chaos: 'K EY1 AA0 S',
    stomach: 'S T AH1 M AX0 K',
    ache: 'EY1 K',
    headache: 'HH EH1 D EY2 K',
    echo: 'EH1 K OW0',
    anchor: 'AE1 NG K AXR0',
    character: 'K AE1 R IH0 K T AXR0',
    chemistry: 'K EH1 M IH0 S T R IY0',
    chemical: 'K EH1 M IH0 K AX0 L',
    architect: 'AA1 R K AH0 T EH2 K T',
    archive: 'AA1 R K AY2 V',
    orchestra: 'AO1 R K AH0 S T R AH0',
    psychology: 'S AY0 K AA1 L AH0 JH IY0',
    technology: 'T EH0 K N AA1 L AH0 JH IY0',
    biology: 'B AY0 AA1 L AH0 JH IY0',
    machine: 'M AH0 SH IY1 N',
    chef: 'SH EH1 F',
    champagne: 'SH AE0 M P EY1 N',
    schedule: 'S K EH1 JH UW0 L',
    receipt: 'R IH0 S IY1 T',
    recipe: 'R EH1 S AH0 P IY0',
    salmon: 'S AE1 M AX0 N',
    almond: 'AA1 M AX0 N D',
    calm: 'K AA1 M',
    palm: 'P AA1 M',
    folk: 'F OW1 K',
    yolk: 'Y OW1 K',
    sword: 'S AO1 R D',
    answer: 'AE1 N S AXR0',
    whole: 'HH OW1 L',
    wrist: 'R IH1 S T',
    wrap: 'R AE1 P',
    knee: 'N IY1',
    knife: 'N AY1 F',
    knight: 'N AY1 T',
    knock: 'N AA1 K',
    knot: 'N AA1 T',
    knowledge: 'N AA1 L IH0 JH',
    sign: 'S AY1 N',
    design: 'D IH0 Z AY1 N',
    foreign: 'F AO1 R AX0 N',
    campaign: 'K AE0 M P EY1 N',
    autumn: 'AO1 T AX0 M',
    column: 'K AA1 L AX0 M',
    hymn: 'HH IH1 M',
    climb: 'K L AY1 M',
    comb: 'K OW1 M',
    bomb: 'B AA1 M',
    tomb: 'T UW1 M',
    lamb: 'L AE1 M',
    limb: 'L IH1 M',
    plumber: 'P L AH1 M AXR0',
    castle: 'K AE1 S AX0 L',
    whistle: 'W IH1 S AX0 L',
    fasten: 'F AE1 S AX0 N',
    christmas: 'K R IH1 S M AX0 S',
    wednesday: 'W EH1 N Z D EY0',
    saturday: 'S AE1 DX AXR0 D EY2',
    february: 'F EH1 B Y UW0 EH2 R IY0',
    library: 'L AY1 B R EH2 R IY0',
    dictionary: 'D IH1 K SH AX0 N EH2 R IY0',
    ordinary: 'AO1 R D AX0 N EH2 R IY0',
    necessary: 'N EH1 S AH0 S EH2 R IY0',
    secretary: 'S EH1 K R AH0 T EH2 R IY0',
    chocolate: 'CH AO1 K L AX0 T',
    climate: 'K L AY1 M AX0 T',
    private: 'P R AY1 V AX0 T',
    separate: 'S EH1 P AXR0 AX0 T',
    accurate: 'AE1 K Y AXR0 AX0 T',
    immediate: 'IH0 M IY1 D IY0 AX0 T',
    favorite: 'F EY1 V AXR0 IH0 T',
    opposite: 'AA1 P AH0 Z IH0 T',
    minute: 'M IH1 N AX0 T',
    business: 'B IH1 Z N AX0 S',
    busy: 'B IH1 Z IY0',
    biscuit: 'B IH1 S K AX0 T',
    circuit: 'S ER1 K AX0 T',
    build: 'B IH1 L D',
    built: 'B IH1 L T',
    building: 'B IH1 L D IH0 NG',
    guilt: 'G IH1 L T',
    guilty: 'G IH1 L T IY0',
    guitar: 'G IH0 T AA1 R',
    guard: 'G AA1 R D',
    guess: 'G EH1 S',
    guest: 'G EH1 S T',
    guide: 'G AY1 D',
    guy: 'G AY1',
    gift: 'G IH1 F T',
    gear: 'G IH1 R',
    geese: 'G IY1 S',
    tiger: 'T AY1 G AXR0',
    finger: 'F IH1 NG G AXR0',
    anger: 'AE1 NG G AXR0',
    hunger: 'HH AH1 NG G AXR0',
    eager: 'IY1 G AXR0',
    target: 'T AA1 R G AX0 T',
    forget: 'F AXR0 G EH1 T',
    forgot: 'F AXR0 G AA1 T',
    forgive: 'F AXR0 G IH1 V',
    begin: 'B IH0 G IH1 N',
    began: 'B IH0 G AE1 N',
    begun: 'B IH0 G AH1 N',
    tongue: 'T AH1 NG',
    league: 'L IY1 G',
    colleague: 'K AA1 L IY0 G',
    dialogue: 'D AY1 AH0 L AO2 G',
    catalog: 'K AE1 DX AH0 L AO2 G',
    blood: 'B L AH1 D',
    flood: 'F L AH1 D',
    heart: 'HH AA1 R T',
    hearth: 'HH AA1 R TH',
    break: 'B R EY1 K',
    steak: 'S T EY1 K',
    bear: 'B EH1 R',
    wear: 'W EH1 R',
    pear: 'P EH1 R',
    swear: 'S W EH1 R',
    tear: 'T EH1 R',
    head: 'HH EH1 D',
    ahead: 'AH0 HH EH1 D',
    bread: 'B R EH1 D',
    dead: 'D EH1 D',
    death: 'D EH1 TH',
    spread: 'S P R EH1 D',
    thread: 'TH R EH1 D',
    instead: 'IH0 N S T EH1 D',
    ready_made: 'R EH1 D IY0 M EY1 D',
    heavy: 'HH EH1 V IY0',
    heaven: 'HH EH1 V AX0 N',
    health: 'HH EH1 L TH',
    healthy: 'HH EH1 L TH IY0',
    wealth: 'W EH1 L TH',
    feather: 'F EH1 DH AXR0',
    leather: 'L EH1 DH AXR0',
    treasure: 'T R EH1 ZH AXR0',
    leisure: 'L IY1 ZH AXR0',
    seizure: 'S IY1 ZH AXR0',
    closure: 'K L OW1 ZH AXR0',
    exposure: 'IH0 K S P OW1 ZH AXR0',
    sugar: 'SH UH1 G AXR0',
    sure: 'SH UH1 R',
    ensure: 'IH0 N SH UH1 R',
    pressure: 'P R EH1 SH AXR0',
    issue: 'IH1 SH UW0',
    tissue: 'T IH1 SH UW0',
    ocean: 'OW1 SH AX0 N',
    special: 'S P EH1 SH AX0 L',
    especially: 'IH0 S P EH1 SH AX0 L IY0',
    social: 'S OW1 SH AX0 L',
    official: 'AH0 F IH1 SH AX0 L',
    commercial: 'K AH0 M ER1 SH AX0 L',
    financial: 'F AH0 N AE1 N SH AX0 L',
    ancient: 'EY1 N SH AX0 N T',
    patient: 'P EY1 SH AX0 N T',
    patience: 'P EY1 SH AX0 N S',
    conscience: 'K AA1 N SH AX0 N S',
    conscious: 'K AA1 N SH AX0 S',
    precious: 'P R EH1 SH AX0 S',
    delicious: 'D IH0 L IH1 SH AX0 S',
    anxious: 'AE1 NG K SH AX0 S',
    luxury: 'L AH1 K SH AXR0 IY0',
    passion: 'P AE1 SH AX0 N',
    mission: 'M IH1 SH AX0 N',
    session: 'S EH1 SH AX0 N',
    decision: 'D IH0 S IH1 ZH AX0 N',
    television: 'T EH1 L AH0 V IH2 ZH AX0 N',
    version: 'V ER1 ZH AX0 N',
    occasion: 'AH0 K EY1 ZH AX0 N',
    garage: 'G AH0 R AA1 ZH',
    genre: 'ZH AA1 N R AH0',
    // --- Everyday Flap (DX), Multi-Syllable Academic & Conversational Vocabulary ---
    matter: 'M AE1 DX AXR0',
    butter: 'B AH1 DX AXR0',
    later: 'L EY1 DX AXR0',
    pretty: 'P R IH1 DX IY0',
    party: 'P AA1 R DX IY0',
    bottle: 'B AA1 DX AX0 L',
    bottom: 'B AA1 DX AX0 M',
    total: 'T OW1 DX AX0 L',
    metal: 'M EH1 DX AX0 L',
    notice: 'N OW1 DX IH0 S',
    data: 'D EY1 DX AH0',
    capital: 'K AE1 P IH0 DX AX0 L',
    hospital: 'HH AA1 S P IH2 DX AX0 L',
    political: 'P AH0 L IH1 DX IH0 K AX0 L',
    critical: 'K R IH1 DX IH0 K AX0 L',
    ability: 'AH0 B IH1 L IH0 DX IY0',
    activity: 'AE0 K T IH1 V IH0 DX IY0',
    community: 'K AH0 M Y UW1 N IH0 DX IY0',
    opportunity: 'AA2 P AXR0 T UW1 N IH0 DX IY0',
    quality: 'K W AA1 L IH0 DX IY0',
    security: 'S IH0 K Y UH1 R IH0 DX IY0',
    society: 'S AH0 S AY1 AH0 DX IY0',
    variety: 'V AH0 R AY1 AH0 DX IY0',
    meeting: 'M IY1 DX IH0 NG',
    waiting: 'W EY1 DX IH0 NG',
    eating: 'IY1 DX IH0 NG',
    sitting: 'S IH1 DX IH0 NG',
    program: 'P R OW1 G R AE2 M',
    project: 'P R AA1 JH EH0 K T',
    process: 'P R AA1 S EH0 S',
    product: 'P R AA1 D AH0 K T',
    service: 'S ER1 V IH0 S',
    office: 'AO1 F IH0 S',
    police: 'P AH0 L IY1 S',
    policy: 'P AA1 L AH0 S IY0',
    market: 'M AA1 R K IH0 T',
    company: 'K AH1 M P AH0 N IY0',
    government: 'G AH1 V AXR0 N M AX0 N T',
    president: 'P R EH1 Z IH0 D AX0 N T',
    history: 'HH IH1 S T AXR0 IY0',
    story: 'S T AO1 R IY0',
    memory: 'M EH1 M AXR0 IY0',
    theory: 'TH IY1 AXR0 IY0',
    category: 'K AE1 DX AH0 G AO2 R IY0',
    energy: 'EH1 N AXR0 JH IY0',
    strategy: 'S T R AE1 DX AH0 JH IY0',
    moment: 'M OW1 M AX0 N T',
    second: 'S EH1 K AX0 N D',
    hour: 'AW1 AXR0',
    honest: 'AA1 N AX0 S T',
    honor: 'AA1 N AXR0',
    heir: 'EH1 R',
    week: 'W IY1 K',
    month: 'M AH1 N TH',
    reason: 'R IY1 Z AX0 N',
    season: 'S IY1 Z AX0 N',
    person: 'P ER1 S AX0 N',
    personal: 'P ER1 S AX0 N AX0 L',
    power: 'P AW1 AXR0',
    powerful: 'P AW1 AXR0 F AH0 L',
    money: 'M AH1 N IY0',
    honey: 'HH AH1 N IY0',
    video: 'V IH1 D IY0 OW0',
    radio: 'R EY1 D IY0 OW0',
    audio: 'AA1 D IY0 OW0',
    media: 'M IY1 D IY0 AH0',
    example: 'IH0 G Z AE1 M P AX0 L',
    result: 'R IH0 Z AH1 L T',
    effect: 'IH0 F EH1 K T',
    effort: 'EH1 F AXR0 T',
    level: 'L EH1 V AX0 L',
    value: 'V AE1 L Y UW0',
    action: 'AE1 K SH AX0 N',
    section: 'S EH1 K SH AX0 N',
    position: 'P AH0 Z IH1 SH AX0 N',
    condition: 'K AH0 N D IH1 SH AX0 N',
    attention: 'AH0 T EH1 N SH AX0 N',
    direction: 'D AXR0 EH1 K SH AX0 N',
    production: 'P R AH0 D AH1 K SH AX0 N',
    communication: 'K AH0 M Y UW2 N AH0 K EY1 SH AX0 N',
    conversation: 'K AA2 N V AXR0 S EY1 SH AX0 N',
    organization: 'AO2 R G AH0 N AH0 Z EY1 SH AX0 N',
    population: 'P AA2 P Y AH0 L EY1 SH AX0 N',
    generation: 'JH EH2 N AXR0 EY1 SH AX0 N',
    situation: 'S IH2 CH UW0 EY1 SH AX0 N',
    relationship: 'R IH0 L EY1 SH AX0 N SH IH2 P',
    experience: 'IH0 K S P IH1 R IY0 AX0 N S',
    audience: 'AO1 D IY0 AX0 N S',
    environment: 'IH0 N V AY1 R AX0 N M AX0 N T',
    development: 'D IH0 V EH1 L AX0 P M AX0 N T',
    movement: 'M UW1 V M AX0 N T',
    research: 'R IY1 S ER0 CH',
    truth: 'T R UW1 TH',
    youth: 'Y UW1 TH',
    south: 'S AW1 TH',
    southern: 'S AH1 DH AXR0 N',
    northern: 'N AO1 R DH AXR0 N',
    east: 'IY1 S T',
    west: 'W EH1 S T',
    center: 'S EH1 N T AXR0',
    central: 'S EH1 N T R AX0 L',
    street: 'S T R IY1 T',
    home: 'HH OW1 M',
    room: 'R UW1 M',
    body: 'B AA1 D IY0',
    mind: 'M AY1 N D',
    eye: 'AY1',
    face: 'F EY1 S',
    probably: 'P R AA1 B AH0 B L IY0',
    finally: 'F AY1 N AX0 L IY0',
    quickly: 'K W IH1 K L IY0',
    slowly: 'S L OW1 L IY0',
    clearly: 'K L IH1 R L IY0',
    nearly: 'N IH1 R L IY0',
    early: 'ER1 L IY0',
    already: 'AO0 L R EH1 D IY0',
    almost: 'AO1 L M OW2 S T',
    perhaps: 'P AXR0 HH AE1 P S',
    maybe: 'M EY1 B IY0',
    quite: 'K W AY1 T',
    quiet: 'K W AY1 AX0 T',
    rather: 'R AE1 DH AXR0',
    ever: 'EH1 V AXR0',
    however: 'HH AW0 EH1 V AXR0',
    whatever: 'W AH2 T EH1 V AXR0',
    whenever: 'W EH0 N EH1 V AXR0',
    wherever: 'W EH0 R EH1 V AXR0',
    happy: 'HH AE1 P IY0',
    easy: 'IY1 Z IY0',
    easily: 'IY1 Z AH0 L IY0',
    certain: 'S ER1 T AX0 N',
    certainly: 'S ER1 T AX0 N L IY0',
    local: 'L OW1 K AX0 L',
    national: 'N AE1 SH AX0 N AX0 L',
    international: 'IH2 N T AXR0 N AE1 SH AX0 N AX0 L',
    general: 'JH EH1 N AXR0 AX0 L',
    public: 'P AH1 B L IH0 K',
    common: 'K AA1 M AX0 N',
    popular: 'P AA1 P Y AH0 L AXR0',
    similar: 'S IH1 M AH0 L AXR0',
    regular: 'R EH1 G Y AH0 L AXR0',
    particular: 'P AXR0 T IH1 K Y AH0 L AXR0',
    modern: 'M AA1 D AXR0 N',
    serious: 'S IH1 R IY0 AX0 S',
    various: 'V EH1 R IY0 AX0 S',
    curious: 'K Y UH1 R IY0 AX0 S',
    obvious: 'AA1 B V IY0 AX0 S',
    previous: 'P R IY1 V IY0 AX0 S',
    true: 'T R UW1',
    blue: 'B L UW1',
    clue: 'K L UW1',
    glue: 'G L UW1',
    due: 'D UW1',
    cue: 'K Y UW1',
    hue: 'HH Y UW1',
    statue: 'S T AE1 CH UW0',
    rescue: 'R EH1 S K Y UW0',
    argue: 'AA1 R G Y UW0',
    continue: 'K AX0 N T IH1 N Y UW0',
    avenue: 'AE1 V AX0 N UW2',
    vague: 'V EY1 G',
    truly: 'T R UW1 L IY0',
    believe: 'B IH0 L IY1 V',
    receive: 'R IH0 S IY1 V',
    achieve: 'AH0 CH IY1 V',
    understand: 'AH2 N D AXR0 S T AE1 N D',
    remember: 'R IH0 M EH1 M B AXR0',
    consider: 'K AH0 N S IH1 D AXR0',
    become: 'B IH0 K AH1 M',
    became: 'B IH0 K EY1 M',
    bring: 'B R IH1 NG',
    brought: 'B R AO1 T',
    change: 'CH EY1 N JH',
    create: 'K R IY0 EY1 T',
    decide: 'D IH0 S AY1 D',
    expect: 'IH0 K S P EH1 K T',
    explain: 'IH0 K S P L EY1 N',
    follow: 'F AA1 L OW0',
    happen: 'HH AE1 P AX0 N',
    help: 'HH EH1 L P',
    hope: 'HH OW1 P',
    include: 'IH0 N K L UW1 D',
    let: 'L EH1 T',
    like: 'L AY1 K',
    lose: 'L UW1 Z',
    lost: 'L AO1 S T',
    mean: 'M IY1 N',
    meant: 'M EH1 N T',
    offer: 'AO1 F AXR0',
    play: 'P L EY1',
    provide: 'P R AH0 V AY1 D',
    reach: 'R IY1 CH',
    remain: 'R IH0 M EY1 N',
    require: 'R IH0 K W AY1 AXR0',
    return: 'R IH0 T ER1 N',
    run: 'R AH1 N',
    saw: 'S AO1',
    seen: 'S IY1 N',
    send: 'S EH1 N D',
    sent: 'S EH1 N T',
    show: 'SH OW1',
    sit: 'S IH1 T',
    spoke: 'S P OW1 K',
    spoken: 'S P OW1 K AX0 N',
    spend: 'S P EH1 N D',
    spent: 'S P EH1 N T',
    stand: 'S T AE1 N D',
    stood: 'S T UH1 D',
    suggest: 'S AH0 G JH EH1 S T',
    try: 'T R AY1',
    tried: 'T R AY1 D',
    wait: 'W EY1 T',
    win: 'W IH1 N',
    won: 'W AH1 N',
    wonder: 'W AH1 N D AXR0',
    hi: 'HH AY1',
    hey: 'HH EY1',
    okay: 'OW2 K EY1',
    ok: 'OW2 K EY1',
    please: 'P L IY1 Z',
    sorry: 'S AA1 R IY0',
    thanks: 'TH AE1 NG K S',
    welcome: 'W EH1 L K AX0 M',
    // --- Probe & High-Frequency Irregular / Morphological Roots ([EN-01]) ---
    ago: 'AH0 G OW1',
    away: 'AH0 W EY1',
    amaze: 'AH0 M EY1 Z',
    amazing: 'AH0 M EY1 Z IH0 NG',
    amazed: 'AH0 M EY1 Z D',
    around: 'AH0 R AW1 N D',
    along: 'AH0 L AO1 NG',
    among: 'AH0 M AH1 NG',
    aside: 'AH0 S AY1 D',
    awake: 'AH0 W EY1 K',
    aware: 'AH0 W EH1 R',
    alive: 'AH0 L AY1 V',
    alone: 'AH0 L OW1 N',
    asleep: 'AH0 S L IY1 P',
    afraid: 'AH0 F R EY1 D',
    across: 'AH0 K R AO1 S',
    above: 'AH0 B AH1 V',
    agree: 'AH0 G R IY1',
    allow: 'AH0 L AW1',
    appear: 'AH0 P IH1 R',
    apply: 'AH0 P L AY1',
    arrive: 'AH0 R AY1 V',
    attack: 'AH0 T AE1 K',
    attempt: 'AH0 T EH1 M P T',
    avoid: 'AH0 V OY1 D',
    award: 'AH0 W AO1 R D',
    watch: 'W AA1 CH',
    watching: 'W AA1 CH IH0 NG',
    wash: 'W AA1 SH',
    wander: 'W AA1 N D AXR0',
    wallet: 'W AA1 L IH0 T',
    swallow: 'S W AA1 L OW0',
    warm: 'W AO1 R M',
    war: 'W AO1 R',
    warn: 'W AO1 R N',
    warning: 'W AO1 R N IH0 NG',
    ward: 'W AO1 R D',
    reward: 'R IH0 W AO1 R D',
    towards: 'T AH0 W AO1 R D Z',
    toward: 'T AH0 W AO1 R D',
    quarter: 'K W AO1 R DX AXR0',
    swarm: 'S W AO1 R M',
    dwarf: 'D W AO1 R F',
    yellow: 'Y EH1 L OW0',
    lily: 'L IH1 L IY0',
    lilies: 'L IH1 L IY0 Z',
    glow: 'G L OW1',
    low: 'L OW1',
    slow: 'S L OW1',
    grow: 'G R OW1',
    grown: 'G R OW1 N',
    snow: 'S N OW1',
    blow: 'B L OW1',
    blown: 'B L OW1 N',
    flow: 'F L OW1',
    throw: 'TH R OW1',
    thrown: 'TH R OW1 N',
    row: 'R OW1',
    crow: 'K R OW1',
    bowl: 'B OW1 L',
    own: 'OW1 N',
    shown: 'SH OW1 N',
    known: 'N OW1 N',
    below: 'B IH0 L OW1',
    window: 'W IH1 N D OW0',
    shadow: 'SH AE1 D OW0',
    narrow: 'N AE1 R OW0',
    tomorrow: 'T AH0 M AA1 R OW0',
    borrow: 'B AA1 R OW0',
    hollow: 'HH AA1 L OW0',
    pillow: 'P IH1 L OW0',
    fellow: 'F EH1 L OW0',
    rural: 'R UH1 R AX0 L',
    plural: 'P L UH1 R AX0 L',
    neural: 'N UH1 R AX0 L',
    valley: 'V AE1 L IY0',
    alley: 'AE1 L IY0',
    monkey: 'M AH1 NG K IY0',
    journey: 'JH ER1 N IY0',
    key: 'K IY1',
    thirty: 'TH ER1 DX IY0',
    three: 'TH R IY1',
    brave: 'B R EY1 V',
    science: 'S AY1 AX0 N S',
    scientist: 'S AY1 AX0 N T IH0 S T',
    scientists: 'S AY1 AX0 N T IH0 S T S',
    scientific: 'S AY2 AX0 N T IH1 F IH0 K',
    client: 'K L AY1 AX0 N T',
    giant: 'JH AY1 AX0 N T',
    trial: 'T R AY1 AX0 L',
    dial: 'D AY1 AX0 L',
    prior: 'P R AY1 AXR0',
    lion: 'L AY1 AX0 N',
    riot: 'R AY1 AX0 T',
    strict: 'S T R IH1 K T',
    strictly: 'S T R IH1 K T L IY0',
    analyze: 'AE1 N AX0 L AY2 Z',
    analyzed: 'AE1 N AX0 L AY2 Z D',
    analyzing: 'AE1 N AX0 L AY2 Z IH0 NG',
    analysis: 'AH0 N AE1 L AH0 S IH0 S',
    paralyze: 'P AE1 R AX0 L AY2 Z',
    sixth: 'S IH1 K S TH',
    fifth: 'F IH1 F TH',
    fourth: 'F AO1 R TH',
    eighth: 'EY1 T TH',
    ninth: 'N AY1 N TH',
    twelfth: 'T W EH1 L F TH',
    strange: 'S T R EY1 N JH',
    stranger: 'S T R EY1 N JH AXR0',
    range: 'R EY1 N JH',
    danger: 'D EY1 N JH AXR0',
    dangerous: 'D EY1 N JH AXR0 AX0 S',
    angel: 'EY1 N JH AX0 L',
    arrange: 'AH0 R EY1 N JH',
    exchange: 'IH0 K S CH EY1 N JH',
    phenomenon: 'F AH0 N AA1 M IH0 N AA2 N',
    "phenomenon's": 'F AH0 N AA1 M IH0 N AA2 N Z',
    phenomenons: 'F AH0 N AA1 M IH0 N AA2 N Z',
    phenomena: 'F AH0 N AA1 M IH0 N AH0',
    complex: 'K AA1 M P L EH0 K S',
    text: 'T EH1 K S T',
    texts: 'T EH1 K S T S',
    context: 'K AA1 N T EH0 K S T',
    photograph: 'F OW1 DX AH0 G R AE2 F',
    photography: 'F AH0 T AA1 G R AH0 F IY0',
    photographic: 'F OW2 DX AH0 G R AE1 F IH0 K',
    photographer: 'F AH0 T AA1 G R AH0 F AXR0',
    record: 'R EH1 K AXR0 D',
    every: 'EH1 V R IY0',
    tiny: 'T AY1 N IY0',
    detail: 'D IH0 T EY1 L',
    details: 'D IH0 T EY1 L Z',
    detailed: 'D IH0 T EY1 L D',
    without: 'W IH0 DH AW1 T',
    within: 'W IH0 DH IH1 N',
    noise: 'N OY1 Z',
    noisy: 'N OY1 Z IY0',
    lazy: 'L EY1 Z IY0',
    crazy: 'K R EY1 Z IY0',
    cozy: 'K OW1 Z IY0',
    daisy: 'D EY1 Z IY0',
    rosy: 'R OW1 Z IY0',
    distort: 'D IH0 S T AO1 R T',
    distortion: 'D IH0 S T AO1 R SH AX0 N',
    engine: 'EH1 N JH IH0 N',
    engines: 'EH1 N JH IH0 N Z',
    engineer: 'EH2 N JH AH0 N IH1 R',
    engineering: 'EH2 N JH AH0 N IH1 R IH0 NG',
    imagine: 'IH0 M AE1 JH IH0 N',
    origin: 'AO1 R AH0 JH IH0 N',
    original: 'AH0 R IH1 JH AH0 N AX0 L',
    margin: 'M AA1 R JH IH0 N',
    logic: 'L AA1 JH IH0 K',
    logical: 'L AA1 JH IH0 K AX0 L',
    magic: 'M AE1 JH IH0 K',
    tragic: 'T R AE1 JH IH0 K',
    morning: 'M AO1 R N IH0 NG',
    pass: 'P AE1 S',
    passed: 'P AE1 S T',
    check: 'CH EH1 K',
    plus: 'P L AH1 S',
    sharp: 'SH AA1 R P',
    percent: 'P AXR0 S EH1 N T',
    // --- Conversational Contractions ---
    "don't": 'D OW1 N T',
    "doesn't": 'D AH1 Z AX0 N T',
    "didn't": 'D IH1 D AX0 N T',
    "can't": 'K AE1 N T',
    cannot: 'K AE1 N AA2 T',
    "won't": 'W OW1 N T',
    "wouldn't": 'W UH1 D AX0 N T',
    "couldn't": 'K UH1 D AX0 N T',
    "shouldn't": 'SH UH1 D AX0 N T',
    "isn't": 'IH1 Z AX0 N T',
    "aren't": 'AA1 R AX0 N T',
    "wasn't": 'W AA1 Z AX0 N T',
    "weren't": 'W ER1 N T',
    "haven't": 'HH AE1 V AX0 N T',
    "hasn't": 'HH AE1 Z AX0 N T',
    "hadn't": 'HH AE1 D AX0 N T',
    "i'm": 'AY1 M',
    "i've": 'AY1 V',
    "i'll": 'AY1 L',
    "i'd": 'AY1 D',
    "you're": 'Y UH1 R',
    "you've": 'Y UW1 V',
    "you'll": 'Y UW1 L',
    "you'd": 'Y UW1 D',
    "he's": 'HH IY1 Z',
    "she's": 'SH IY1 Z',
    "it's": 'IH1 T S',
    "we're": 'W IH1 R',
    "we've": 'W IY1 V',
    "we'll": 'W IY1 L',
    "they're": 'DH EH1 R',
    "they've": 'DH EY1 V',
    "they'll": 'DH EY1 L',
    "that's": 'DH AE1 T S',
    "there's": 'DH EH1 R Z',
    "here's": 'HH IH1 R Z',
    "let's": 'L EH1 T S',
    "what's": 'W AH1 T S',
    "where's": 'W EH1 R Z',
    "who's": 'HH UW1 Z',
    "how's": 'HH AW1 Z',
});
export const FUNCTION_WEAK_FORMS = nullProtoStringMap({
    a: 'AX0',
    an: 'AX0 N',
    the: 'DH AX0',
    to: 'T AX0',
    into: 'IH0 N T AX0',
    of: 'AX0 V',
    and: 'AX0 N D',
    for: 'F AXR0',
    from: 'F R AX0 M',
    at: 'AX0 T',
    in: 'IH0 N',
    on: 'AA0 N',
    by: 'B AY0',
    am: 'AX0 M',
    is: 'IH0 Z',
    was: 'W AX0 Z',
    are: 'AA0 R',
    were: 'W AXR0',
    be: 'B IY0',
    been: 'B IH0 N',
    have: 'HH AX0 V',
    has: 'HH AX0 Z',
    had: 'HH AX0 D',
    do: 'D AX0',
    does: 'D AX0 Z',
    did: 'D IH0 D',
    can: 'K AX0 N',
    could: 'K UH0 D',
    would: 'W UH0 D',
    should: 'SH UH0 D',
    will: 'W IH0 L',
    shall: 'SH AX0 L',
    must: 'M AX0 S T',
    or: 'AXR0',
    as: 'AX0 Z',
    but: 'B AX0 T',
    than: 'DH AX0 N',
    if: 'IH0 F',
    that: 'DH AX0 T',
    this: 'DH IH0 S',
    some: 'S AX0 M',
    with: 'W IH0 DH',
    you: 'Y UW0',
    your: 'Y AXR0',
    he: 'HH IY0',
    him: 'HH IH0 M',
    his: 'HH IH0 Z',
    she: 'SH IY0',
    her: 'HH AXR0',
    we: 'W IY0',
    us: 'AX0 S',
    our: 'AA0 R',
    they: 'DH EY0',
    them: 'DH AX0 M',
    their: 'DH EH0 R',
    me: 'M IY0',
    my: 'M AY0',
    it: 'IH0 T',
    its: 'IH0 T S',
});
export const CONNECTED_LEXICAL_REDUCTIONS = nullProtoStringMap({
    hello: 'HH AH0 L OW1',
});
export const CLAUSE_FINAL_ENCLITIC_PRONOUNS = nullProtoStringMap({
    you: 'Y UW0',
    me: 'M IY0',
    him: 'HH IH0 M',
    it: 'IH0 T',
    us: 'AX0 S',
    them: 'DH AX0 M',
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
    { pat: 'ought', phones: ['AO1', 'T'] },
    { pat: 'aught', phones: ['AO1', 'T'] },
    { pat: 'cious', phones: ['SH', 'AX0', 'S'], penultStress: true },
    { pat: 'tious', phones: ['SH', 'AX0', 'S'], penultStress: true },
    { pat: 'xious', phones: ['K', 'SH', 'AX0', 'S'], penultStress: true },
    { pat: 'ssion', phones: ['SH', 'AX0', 'N'], penultStress: true },
    { pat: 'cial', phones: ['SH', 'AX0', 'L'], penultStress: true },
    { pat: 'tial', phones: ['SH', 'AX0', 'L'], penultStress: true },
    { pat: 'cian', phones: ['SH', 'AX0', 'N'], penultStress: true },
    { pat: 'tion', phones: ['SH', 'AX0', 'N'], penultStress: true },
    { pat: 'sion', phones: ['ZH', 'AX0', 'N'], penultStress: true },
    { pat: 'ture', phones: ['CH', 'AXR0'], allowSilentEOverlap: true },
    { pat: 'sure', phones: ['ZH', 'AXR0'], allowSilentEOverlap: true },
    { pat: 'eigh', phones: ['EY1'] },
    { pat: 'ough', phones: ['AO1'] },
    { pat: 'tch', phones: ['CH'] },
    { pat: 'dge', phones: ['JH'], allowSilentEOverlap: true },
    { pat: 'igh', phones: ['AY1'] },
    { pat: 'alk', phones: ['AO1', 'K'] },
    { pat: 'alm', phones: ['AA1', 'M'] },
    { pat: 'olk', phones: ['OW1', 'K'] },
    { pat: 'sh', phones: ['SH'] },
    { pat: 'ch', phones: ['CH'] },
    { pat: 'th', phones: ['TH'] },
    { pat: 'ph', phones: ['F'] },
    { pat: 'wh', phones: ['W'] },
    { pat: 'qu', phones: ['K', 'W'] },
    { pat: 'ck', phones: ['K'] },
    { pat: 'ng', phones: ['NG'] },
    { pat: 'nk', phones: ['NG', 'K'] },
    { pat: 'kn', phones: ['N'] },
    { pat: 'wr', phones: ['R'] },
    { pat: 'ee', phones: ['IY1'] },
    { pat: 'ea', phones: ['IY1'] },
    { pat: 'oo', phones: ['UW1'] },
    { pat: 'ew', phones: ['UW1'] },
    { pat: 'ue', phones: ['UW1'], allowSilentEOverlap: true },
    { pat: 'ai', phones: ['EY1'] },
    { pat: 'ay', phones: ['EY1'] },
    { pat: 'oa', phones: ['OW1'] },
    { pat: 'oi', phones: ['OY1'] },
    { pat: 'oy', phones: ['OY1'] },
    { pat: 'ou', phones: ['AW1'] },
    { pat: 'ow', phones: ['AW1'] },
    { pat: 'au', phones: ['AO1'] },
    { pat: 'aw', phones: ['AO1'] },
    { pat: 'ar', phones: ['AA1', 'R'] },
    { pat: 'or', phones: ['AO1', 'R'] },
    { pat: 'er', phones: ['ER1'] },
    { pat: 'ir', phones: ['ER1'] },
    { pat: 'ur', phones: ['ER1'] },
];
export const ENGLISH_LETTER_NAMES = nullProtoStringMap({
    a: 'EY1',
    b: 'B IY1',
    c: 'S IY1',
    d: 'D IY1',
    e: 'IY1',
    f: 'EH1 F',
    g: 'JH IY1',
    h: 'EY1 CH',
    i: 'AY1',
    j: 'JH EY1',
    k: 'K EY1',
    l: 'EH1 L',
    m: 'EH1 M',
    n: 'EH1 N',
    o: 'OW1',
    p: 'P IY1',
    q: 'K Y UW1',
    r: 'AA1 R',
    s: 'EH1 S',
    t: 'T IY1',
    u: 'Y UW1',
    v: 'V IY1',
    w: 'D AH1 B AX0 L Y UW0',
    x: 'EH1 K S',
    y: 'W AY1',
    z: 'Z IY1',
});
export const KNOWN_ACRONYMS = new Set([
    'tts', 'stt', 'api', 'cpu', 'gpu', 'tpu', 'npu', 'ram', 'rom', 'usb', 'url', 'uri',
    'html', 'css', 'xml', 'sql', 'json', 'yaml', 'csv', 'tsv', 'pdf', 'sdk', 'cli', 'gui',
    'ide', 'llm', 'nlp', 'asr', 'dsp', 'fft', 'lpc', 'hnr', 'snr', 'rms', 'vot', 'f0',
    'ipa', 'g2p', 'tn', 'ui', 'ux', 'ai', 'ml', 'dl', 'cv', 'os', 'io', 'ip', 'tcp', 'udp',
    'http', 'https', 'ssh', 'dns', 'cdn', 'jwt', 'oauth', 'aws', 'gcp', 'ios', 'pc', 'tv',
]);
const MONOMORPHEMIC_ED = new Set([
    'bed', 'red', 'fed', 'led', 'wed', 'shed', 'sled', 'fled', 'bled', 'bred', 'shred',
    'speed', 'need', 'feed', 'seed', 'weed', 'deed', 'reed', 'bleed', 'breed', 'greed',
    'naked', 'wicked', 'sacred', 'hatred', 'hundred', 'kindred',
]);
const MONOMORPHEMIC_ING = new Set([
    'thing', 'bring', 'sing', 'ring', 'king', 'wing', 'spring', 'string', 'swing',
    'cling', 'fling', 'sting', 'sling', 'wring', 'ceiling', 'morning', 'evening', 'nothing', 'during',
]);
const MONOMORPHEMIC_S = new Set([
    'as', 'is', 'his', 'was', 'has', 'yes', 'bus', 'gas', 'plus', 'thus', 'this', 'us',
    'lens', 'chaos', 'cosmos', 'canvas', 'atlas', 'alias', 'bias', 'virus', 'status',
    'focus', 'bonus', 'campus', 'census', 'chorus', 'circus', 'citrus', 'consensus',
    'crisis', 'basis', 'thesis', 'axis', 'analysis', 'diagnosis', 'series', 'species', 'always',
]);
const MONOSYLLABLE_OW_LONG = new Set([
    'glow', 'low', 'slow', 'grow', 'snow', 'show', 'know', 'blow', 'flow', 'throw',
    'row', 'crow', 'bowl', 'own', 'tow', 'mow', 'sow', 'bow', 'stow',
]);
function appendPluralOrPossessiveAllomorph(stemArpa) {
    const trimmed = stemArpa.trim();
    if (!trimmed)
        return '';
    const lastPhone = trimmed.split(/\s+/).pop()?.replace(/[012]$/, '') ?? '';
    if (/^(S|Z|SH|ZH|CH|JH)$/.test(lastPhone))
        return `${trimmed} IH0 Z`;
    if (/^(P|T|K|F|TH)$/.test(lastPhone))
        return `${trimmed} S`;
    return `${trimmed} Z`;
}
function appendPastEdAllomorph(stemArpa) {
    const trimmed = stemArpa.trim();
    if (!trimmed)
        return '';
    const lastPhone = trimmed.split(/\s+/).pop()?.replace(/[012]$/, '') ?? '';
    if (/^(T|D|DX)$/.test(lastPhone))
        return `${trimmed} IH0 D`;
    if (/^(P|K|F|TH|S|SH|CH)$/.test(lastPhone))
        return `${trimmed} T`;
    return `${trimmed} D`;
}
function spellLettersToArpabet(letters) {
    return Array.from(letters.toLowerCase())
        .map((ch) => (Object.hasOwn(ENGLISH_LETTER_NAMES, ch) ? ENGLISH_LETTER_NAMES[ch] : ''))
        .filter(Boolean)
        .join(' ');
}
export function fallbackEnglishWordToArpabet(rawWord, depth = 0) {
    const trimmedRaw = String(rawWord || '').trim();
    if (/^\d+$/.test(trimmedRaw)) {
        return englishNumberToArpabet(trimmedRaw);
    }
    const alphaRaw = trimmedRaw.replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, '');
    if (!alphaRaw)
        return '';
    // [TN-01] Acronym & single-letter letter-name spelling:
    // 1) Known acronyms (TTS, API, CPU, ...) or 2-5 char uppercase consonant-only / acronym strings
    const lowerAlpha = alphaRaw.toLowerCase();
    if (KNOWN_ACRONYMS.has(lowerAlpha) ||
        (/^[A-Z]{2,5}$/.test(alphaRaw) &&
            !Object.hasOwn(ENGLISH_LEXICON, lowerAlpha) &&
            !/[AEIOUY]/.test(alphaRaw))) {
        return spellLettersToArpabet(alphaRaw);
    }
    // 2) Single Latin letter B..Z (never a lexical English word; standalone 'a' and 'I' remain article/pronoun)
    if (/^[b-hj-zB-HJ-Z]$/.test(alphaRaw)) {
        return ENGLISH_LETTER_NAMES[lowerAlpha] ?? '';
    }
    const w = lowerAlpha.replace(/[^a-z']/g, '');
    if (!w)
        return '';
    if (Object.hasOwn(ENGLISH_LEXICON, w))
        return ENGLISH_LEXICON[w];
    // Possessive 's: resolve stem first, then attach phonologically conditioned [-z / -s / -ɪz]!
    if (depth < 3 && w.length > 2 && w.endsWith("'s")) {
        const possStem = w.slice(0, -2).replace(/'/g, '');
        if (possStem) {
            const stemArpa = Object.hasOwn(ENGLISH_LEXICON, possStem)
                ? ENGLISH_LEXICON[possStem]
                : fallbackEnglishWordToArpabet(possStem, depth + 1);
            if (stemArpa)
                return appendPluralOrPossessiveAllomorph(stemArpa);
        }
    }
    const cleanW = w.replace(/'s$/, 's').replace(/'/g, '');
    if (!cleanW)
        return '';
    if (Object.hasOwn(ENGLISH_LEXICON, cleanW))
        return ENGLISH_LEXICON[cleanW];
    if (cleanW.length === 1 && Object.hasOwn(ENGLISH_LETTER_NAMES, cleanW) && cleanW !== 'a' && cleanW !== 'i') {
        return ENGLISH_LETTER_NAMES[cleanW];
    }
    // Recursive stem-first morphophonemic inflections (-ies, -ied, -ed, -ing, -es, -s) & productive suffixes
    if (depth < 3) {
        // 1. -ies plural / 3sg (`lilies -> lily + Z`, `flies -> fly + Z`)
        if (cleanW.length >= 4 && /[^aeiou]ies$/.test(cleanW)) {
            const stemY = `${cleanW.slice(0, -3)}y`;
            const stemArpa = Object.hasOwn(ENGLISH_LEXICON, stemY)
                ? ENGLISH_LEXICON[stemY]
                : fallbackEnglishWordToArpabet(stemY, depth + 1);
            if (stemArpa)
                return `${stemArpa} Z`;
        }
        // 2. -ied past (`studied -> study + D`, `tried -> try + D`)
        if (cleanW.length >= 4 && /[^aeiou]ied$/.test(cleanW)) {
            const stemY = `${cleanW.slice(0, -3)}y`;
            const stemArpa = Object.hasOwn(ENGLISH_LEXICON, stemY)
                ? ENGLISH_LEXICON[stemY]
                : fallbackEnglishWordToArpabet(stemY, depth + 1);
            if (stemArpa)
                return `${stemArpa} D`;
        }
        // 3. -ed past/participle (`analyzed -> analyze + D`, `walked -> walk + T`, `wanted -> want + IH0 D`)
        if (cleanW.length >= 4 &&
            cleanW.endsWith('ed') &&
            !cleanW.endsWith('eed') &&
            !MONOMORPHEMIC_ED.has(cleanW)) {
            const stem = cleanW.slice(0, -2);
            const stemE = cleanW.slice(0, -1); // silent-e stem (`amazed -> amaze`, `analyzed -> analyze`)
            const stemSingle = stem.length >= 3 &&
                stem[stem.length - 1] === stem[stem.length - 2] &&
                !'slzfv'.includes(stem[stem.length - 1])
                ? stem.slice(0, -1)
                : '';
            let baseArpa = null;
            if (Object.hasOwn(ENGLISH_LEXICON, stem))
                baseArpa = ENGLISH_LEXICON[stem];
            else if (Object.hasOwn(ENGLISH_LEXICON, stemE))
                baseArpa = ENGLISH_LEXICON[stemE];
            else if (stemSingle && Object.hasOwn(ENGLISH_LEXICON, stemSingle)) {
                baseArpa = ENGLISH_LEXICON[stemSingle];
            }
            else {
                // Heuristic: if stem ends in V + single C (not x/w/y) or -yz/-ng/-dg/-lv/-rv/-th, prefer silent-e stemE!
                const preferStemE = /(yz|dg|ng|lv|rv|zv|cg)$/.test(stem) ||
                    (/[aeiou][bcdfghjklmnprstvz]$/.test(stem) && !/(er|or|ar|ur|ir|en|el|on|in|it|at|et|ut|op|up)$/.test(stem));
                const chosenStem = stemSingle || (preferStemE ? stemE : stem);
                baseArpa = fallbackEnglishWordToArpabet(chosenStem, depth + 1);
            }
            if (baseArpa)
                return appendPastEdAllomorph(baseArpa);
        }
        // 4. -ing progressive (`amazing -> amaze + IH0 NG`, `watching -> watch + IH0 NG`)
        if (cleanW.length >= 5 &&
            cleanW.endsWith('ing') &&
            !MONOMORPHEMIC_ING.has(cleanW)) {
            const stem = cleanW.slice(0, -3);
            const stemE = `${stem}e`;
            const stemSingle = stem.length >= 3 &&
                stem[stem.length - 1] === stem[stem.length - 2] &&
                !'slzfv'.includes(stem[stem.length - 1])
                ? stem.slice(0, -1)
                : '';
            let baseArpa = null;
            if (Object.hasOwn(ENGLISH_LEXICON, stem))
                baseArpa = ENGLISH_LEXICON[stem];
            else if (Object.hasOwn(ENGLISH_LEXICON, stemE))
                baseArpa = ENGLISH_LEXICON[stemE];
            else if (stemSingle && Object.hasOwn(ENGLISH_LEXICON, stemSingle)) {
                baseArpa = ENGLISH_LEXICON[stemSingle];
            }
            else if (/[aeiouy]/.test(stem)) {
                const preferStemE = /(yz|dg|ng|lv|rv|zv|cg)$/.test(stem) ||
                    (/[^aeiou][aeiou][bcdfghjklmnprstvz]$/.test(stem) &&
                        !/(er|or|ar|ur|ir|en|el|on|in|it|et)$/.test(stem));
                const chosenStem = stemSingle || (preferStemE ? stemE : stem);
                baseArpa = fallbackEnglishWordToArpabet(chosenStem, depth + 1);
            }
            if (baseArpa)
                return `${baseArpa} IH0 NG`;
        }
        // 5. -es plural/3sg (`watches -> watch + IH0 Z`, `changes -> change + IH0 Z`)
        if (cleanW.length >= 4 && cleanW.endsWith('es') && !MONOMORPHEMIC_S.has(cleanW)) {
            const stem1 = cleanW.slice(0, -2);
            const stem2 = cleanW.slice(0, -1);
            if (Object.hasOwn(ENGLISH_LEXICON, stem1) && /(SH|CH|S|Z|ZH|JH)$/.test(ENGLISH_LEXICON[stem1])) {
                return `${ENGLISH_LEXICON[stem1]} IH0 Z`;
            }
            if (Object.hasOwn(ENGLISH_LEXICON, stem2)) {
                return appendPluralOrPossessiveAllomorph(ENGLISH_LEXICON[stem2]);
            }
            if (/(sh|ch|x|z|ss)$/.test(stem1)) {
                const sArpa = fallbackEnglishWordToArpabet(stem1, depth + 1);
                if (sArpa)
                    return `${sArpa} IH0 Z`;
            }
        }
        // 6. -s plural/3sg (`scientists -> scientist + S`, `texts -> text + S`, `engines -> engine + Z`)
        if (cleanW.length >= 4 &&
            cleanW.endsWith('s') &&
            !cleanW.endsWith('ss') &&
            !cleanW.endsWith('us') &&
            !cleanW.endsWith('is') &&
            !cleanW.endsWith('os') &&
            !cleanW.endsWith('ous') &&
            !MONOMORPHEMIC_S.has(cleanW)) {
            const stem = cleanW.slice(0, -1);
            const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
                ? ENGLISH_LEXICON[stem]
                : fallbackEnglishWordToArpabet(stem, depth + 1);
            if (baseArpa)
                return appendPluralOrPossessiveAllomorph(baseArpa);
        }
        if (cleanW.length > 4 && cleanW.endsWith('ly')) {
            const stem = cleanW.slice(0, -2);
            const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
                ? ENGLISH_LEXICON[stem]
                : stem.endsWith('i')
                    ? fallbackEnglishWordToArpabet(`${stem.slice(0, -1)}y`, depth + 1)
                    : fallbackEnglishWordToArpabet(stem, depth + 1);
            if (baseArpa) {
                return baseArpa.endsWith(' L') ? `${baseArpa} IY0` : `${baseArpa} L IY0`;
            }
        }
        if (cleanW.length > 5 && cleanW.endsWith('ness')) {
            const stem = cleanW.slice(0, -4);
            const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
                ? ENGLISH_LEXICON[stem]
                : fallbackEnglishWordToArpabet(stem, depth + 1);
            if (baseArpa)
                return `${baseArpa} N AX0 S`;
        }
        if (cleanW.length > 5 && cleanW.endsWith('ment')) {
            const stem = cleanW.slice(0, -4);
            const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
                ? ENGLISH_LEXICON[stem]
                : fallbackEnglishWordToArpabet(stem, depth + 1);
            if (baseArpa)
                return `${baseArpa} M AX0 N T`;
        }
        if (cleanW.length > 4 && cleanW.endsWith('ful')) {
            const stem = cleanW.slice(0, -3);
            const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
                ? ENGLISH_LEXICON[stem]
                : fallbackEnglishWordToArpabet(stem, depth + 1);
            if (baseArpa)
                return `${baseArpa} F AH0 L`;
        }
        if (cleanW.length > 5 && cleanW.endsWith('less')) {
            const stem = cleanW.slice(0, -4);
            const baseArpa = Object.hasOwn(ENGLISH_LEXICON, stem)
                ? ENGLISH_LEXICON[stem]
                : fallbackEnglishWordToArpabet(stem, depth + 1);
            if (baseArpa)
                return `${baseArpa} L AX0 S`;
        }
    }
    // Compound-word decomposition for 2 known roots (e.g., sidewalk, sunlight, notebook, raincoat)
    if (cleanW.length >= 6 && cleanW.length <= 14) {
        for (let split = 3; split <= cleanW.length - 3; split++) {
            const left = cleanW.slice(0, split);
            const right = cleanW.slice(split);
            if (Object.hasOwn(ENGLISH_LEXICON, left) && Object.hasOwn(ENGLISH_LEXICON, right)) {
                const leftArpa = ENGLISH_LEXICON[left];
                const rightArpa = ENGLISH_LEXICON[right].replace(/1\b/g, '2');
                return `${leftArpa} ${rightArpa}`;
            }
        }
    }
    const phones = [];
    const hasUnstressedAPrefix = cleanW.length >= 4 &&
        /^a[bcdfghjklmnpqrstvwxz][aeiouy]/.test(cleanW) &&
        !/^(aer|air|aud|aut|ant|arc|art|act|add|all|app|ask|arm)/.test(cleanW);
    const hasSyllabicLe = cleanW.length >= 4 && /[bptdgkfvzc]le$/.test(cleanW);
    const hasAngeEnding = cleanW.length >= 5 && /ange$/.test(cleanW) && !cleanW.endsWith('flange');
    const hasNgeEnding = !hasAngeEnding && cleanW.length >= 4 && /nge$/.test(cleanW);
    const hasGineEnding = cleanW.length >= 5 && /gine$/.test(cleanW);
    const hasGicEnding = cleanW.length >= 5 && /gic$/.test(cleanW);
    const hasGyEnding = cleanW.length >= 5 && /gy$/.test(cleanW);
    const hasLyzeEnding = cleanW.length >= 5 && /yze$/.test(cleanW);
    const hasEyEnding = cleanW.length >= 5 && /[^aeiou]ey$/.test(cleanW) && !cleanW.endsWith('obey') && !cleanW.endsWith('survey') && !cleanW.endsWith('convey');
    const hasFinalMb = cleanW.length >= 4 && /mb$/.test(cleanW);
    const hasConsSilentE = !hasSyllabicLe &&
        !hasAngeEnding &&
        !hasNgeEnding &&
        !hasGineEnding &&
        !hasLyzeEnding &&
        cleanW.length >= 4 &&
        cleanW.endsWith('e') &&
        !cleanW.endsWith('ee') &&
        !cleanW.endsWith('ie') &&
        !cleanW.endsWith('ye') &&
        !(cleanW.endsWith('ue') && !/[aeiouy][gq]ue$/.test(cleanW)) &&
        !cleanW.endsWith('oe') &&
        /[aeiouy]/.test(cleanW.slice(0, -1));
    const hasMagicE = !hasSyllabicLe &&
        !hasAngeEnding &&
        !hasNgeEnding &&
        !hasGineEnding &&
        !hasLyzeEnding &&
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
    else if (hasAngeEnding) {
        scanLen = cleanW.length - 4;
        trailingSuffixPhones = ['EY1', 'N', 'JH'];
    }
    else if (hasNgeEnding) {
        scanLen = cleanW.length - 3;
        trailingSuffixPhones = ['N', 'JH'];
    }
    else if (hasGineEnding) {
        scanLen = cleanW.length - 4;
        trailingSuffixPhones = ['JH', 'IH0', 'N'];
    }
    else if (hasGicEnding) {
        scanLen = cleanW.length - 3;
        trailingSuffixPhones = ['JH', 'IH0', 'K'];
    }
    else if (hasGyEnding) {
        scanLen = cleanW.length - 2;
        trailingSuffixPhones = ['JH', 'IY0'];
    }
    else if (hasLyzeEnding) {
        scanLen = cleanW.length - 3;
        trailingSuffixPhones = ['AY2', 'Z'];
    }
    else if (hasEyEnding) {
        scanLen = cleanW.length - 2;
        trailingSuffixPhones = ['IY0'];
    }
    else if (hasFinalMb) {
        scanLen = cleanW.length - 2;
        trailingSuffixPhones = ['M'];
    }
    else if (hasMagicE || hasConsSilentE) {
        scanLen = cleanW.length - 1;
    }
    let penultTriggerPhoneIdx = hasGicEnding ? -2 : -1;
    let i = 0;
    if (hasUnstressedAPrefix) {
        phones.push('AX0');
        i = 1;
    }
    while (i < scanLen) {
        // Handle 'sc' before front vowel (e.g. scene, scent, science, scientist) -> /s/
        if (cleanW[i] === 's' &&
            i + 2 < cleanW.length &&
            cleanW[i + 1] === 'c' &&
            'eiy'.includes(cleanW[i + 2])) {
            phones.push('S');
            i += 2;
            continue;
        }
        // Word-initial silent 'gn' (e.g. gnome, gnat) -> /n/
        if (i === 0 && cleanW.startsWith('gn')) {
            phones.push('N');
            i += 2;
            continue;
        }
        // [EN-01] war- / quar- rounding rule (`warm, warn, ward`) -> AO1 R
        if (cleanW.startsWith('ar', i) &&
            i > 0 &&
            cleanW[i - 1] === 'w' &&
            (i + 2 >= cleanW.length || !'aeiouy'.includes(cleanW[i + 2]))) {
            phones.push('AO1', 'R');
            i += 2;
            continue;
        }
        // [EN-01] wa- / qua- rounding rule before non-velars (`watch, wash, want, wand`) -> AA1
        if (cleanW[i] === 'a' &&
            i > 0 &&
            cleanW[i - 1] === 'w' &&
            i + 1 < scanLen &&
            !'aeiouygkx'.includes(cleanW[i + 1]) &&
            !cleanW.startsWith('ang', i) &&
            !cleanW.startsWith('ank', i) &&
            !cleanW.startsWith('ax', i) &&
            !(hasMagicE && i === scanLen - 2)) {
            phones.push('AA1');
            i += 1;
            continue;
        }
        // [EN-01] Prevocalic 'i' hiatus rule (`science, quiet, client, giant, trial, dial`) -> AY1
        if (cleanW[i] === 'i' &&
            i + 1 < scanLen &&
            'aeo'.includes(cleanW[i + 1]) &&
            !(i > 0 && (cleanW[i - 1] === 't' || cleanW[i - 1] === 'c' || cleanW[i - 1] === 's') && cleanW.startsWith('ion', i)) &&
            !(i > 0 && (cleanW[i - 1] === 't' || cleanW[i - 1] === 'c' || cleanW[i - 1] === 's' || cleanW[i - 1] === 'x') && cleanW.startsWith('ious', i))) {
            phones.push('AY1');
            i += 1;
            continue;
        }
        // [EN-01] -ow rule: monosyllabic glow/low/slow/show/know & polysyllabic final -ow (yellow, window, follow) -> OW
        if (cleanW.startsWith('ow', i)) {
            const isWordEndOw = i + 2 === cleanW.length;
            const hasEarlierV = /[aeiouy]/.test(cleanW.slice(0, i));
            if (MONOSYLLABLE_OW_LONG.has(cleanW) || (isWordEndOw && hasEarlierV)) {
                phones.push(hasEarlierV ? 'OW0' : 'OW1');
                i += 2;
                continue;
            }
        }
        let hit = false;
        for (const rule of DIGRAPHS) {
            const dg = rule.pat;
            const extraAllow = rule.allowSilentEOverlap ? 1 : 0;
            if (cleanW.startsWith(dg, i) && i + dg.length <= scanLen + extraAllow) {
                if (rule.penultStress) {
                    penultTriggerPhoneIdx = phones.length;
                }
                if (dg === 'sion') {
                    const prevVoicedOrVowel = i > 0 && /[aeiouyrl]/.test(cleanW[i - 1]);
                    phones.push(prevVoicedOrVowel ? 'ZH' : 'SH', 'AX0', 'N');
                }
                else if (dg === 'sure') {
                    const prevVowel = i > 0 && /[aeiouy]/.test(cleanW[i - 1]);
                    if (prevVowel)
                        penultTriggerPhoneIdx = phones.length;
                    phones.push(prevVowel ? 'ZH' : 'SH', 'AXR0');
                }
                else {
                    phones.push(...rule.phones);
                }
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
        const isOpenBeforeTureSure = i + 4 < cleanW.length &&
            (cleanW.startsWith('ture', i + 1) || cleanW.startsWith('sure', i + 1)) &&
            (i === 0 || !'aeiouy'.includes(cleanW[i - 1]));
        const isOpenIgyOrIny = ch === 'i' &&
            i + 2 === cleanW.length - 1 &&
            !'aeiouy'.includes(cleanW[i + 1]) &&
            cleanW[cleanW.length - 1] === 'y' &&
            cleanW.length <= 5;
        const isLastVowelBeforeMagicE = (hasMagicE && i === scanLen - 2) || isOpenBeforeSyllabicLe || isOpenBeforeTureSure || isOpenIgyOrIny;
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
                phones.push(isLastVowelBeforeMagicE ? 'OW1' : (i === cleanW.length - 1 ? 'OW0' : 'AA1'));
                break;
            case 'u':
                phones.push(isLastVowelBeforeMagicE ? 'UW1' : 'AH1');
                break;
            case 'y':
                if (i === 0) {
                    phones.push('Y');
                }
                else if (i === cleanW.length - 1) {
                    const hasEarlierVowel = /[aeiouy]/.test(cleanW.slice(0, -1));
                    phones.push(cleanW.length > 3 && hasEarlierVowel ? 'IY0' : 'AY1');
                }
                else {
                    phones.push(isLastVowelBeforeMagicE ? 'AY1' : 'IH1');
                }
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
            case 'g': {
                const isGeminateG = i > 0 && cleanW[i - 1] === 'g';
                const nextFront = i + 1 < cleanW.length && 'eiy'.includes(cleanW[i + 1]);
                phones.push(!isGeminateG && nextFront ? 'JH' : 'G');
                break;
            }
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
            case 's': {
                // [EN-01] Intervocalic V + s + y (`noisy, easy, rosy, daisy, cozy`) -> voiced Z!
                const prevIsV = i > 0 && /[aeiouy]/.test(cleanW[i - 1]);
                const nextIsFinalY = i + 1 === cleanW.length - 1 && cleanW[i + 1] === 'y';
                phones.push(prevIsV && nextIsFinalY ? 'Z' : 'S');
                break;
            }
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
                phones.push(i === 0 ? 'Z' : 'K', ...(i === 0 ? [] : ['S']));
                break;
            case 'z':
                phones.push('Z');
                break;
            default: break;
        }
        i++;
    }
    if (penultTriggerPhoneIdx === -2) {
        penultTriggerPhoneIdx = phones.length;
    }
    if (trailingSuffixPhones) {
        phones.push(...trailingSuffixPhones);
    }
    // Assign primary stress: for stress-attracting suffixes (-tion/-sion/-cious/-tious/-cial/-tial/-cian/-gic), stress immediately preceding syllable
    if (penultTriggerPhoneIdx > 0) {
        let penultVowelIdx = -1;
        for (let k = penultTriggerPhoneIdx - 1; k >= 0; k--) {
            if (/[012]$/.test(phones[k])) {
                penultVowelIdx = k;
                break;
            }
        }
        if (penultVowelIdx >= 0) {
            const pBase = phones[penultVowelIdx].slice(0, -1);
            const isOpenPenult = penultVowelIdx === penultTriggerPhoneIdx - 1 && !cleanW.includes('ssion') && !hasGicEnding;
            phones[penultVowelIdx] =
                isOpenPenult && pBase === 'AE'
                    ? 'EY1'
                    : isOpenPenult && pBase === 'AA'
                        ? 'OW1'
                        : `${pBase}1`;
            let seenEarlier = false;
            for (let k = 0; k < phones.length; k++) {
                if (k === penultVowelIdx)
                    continue;
                if (/[12]$/.test(phones[k])) {
                    const vBase = phones[k].slice(0, -1);
                    if (!seenEarlier && k < penultTriggerPhoneIdx - 2 && k < penultVowelIdx - 1) {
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
                    // Preserve tense diphthongs (EY, AY, OW, AW, OY) as secondary stress 2 rather than collapsing to schwa!
                    if (/^(EY|AY|OW|AW|OY)$/.test(vBase)) {
                        phones[k] = `${vBase}2`;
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
    if (phones.length === 0)
        return '';
    if (phones.every((p) => !/[012]$/.test(p))) {
        phones.push('AX0');
    }
    return phones.join(' ');
}
