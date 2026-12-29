"""The Case Chronicle quizzes, as the suggest service knows them.

Read by suggest.py, which refuses any question or reader type not listed
here, and by quiz_stats.py, which reports in this order and lists every
type, including ones nobody has been given yet.

Every value a quiz page sends is one of a closed set, so the counts can
only ever be counts of questions and reader types the page really offers.
A question id is the data-q on its <section>, in page order. A type is the
data-type in the list at the end of the page, in the order of the line
drawn under the result (the plaintiff's side first), then the two that sit
in the middle without a lean. Changing either on the page means changing it
here too, or the service refuses it.

Adding a quiz: a row here, keyed by the data-quiz on its .qz.

result_seed: ARTIFICIAL. That many made-up results per reader type are
added to the counts the service sends back to the page, never written to
the database. It lets "Readers who landed here" show a share from the
first reader on (1 real result among 7 seeds reads 25%, not 100%) instead
of waiting for QUIZ_MIN_DISPLAY finished quizzes. The database and
quiz_stats.py hold only real results. Set it to 0 to remove it once there
is real traffic; nothing else needs changing.

poll: the exit poll offered beside a finished quiz's result, for a quiz that
has one: its questions in page order, each with the answers it offers.
'text' says its Other takes a few typed words. A question id is the data-p
on the poll's <fieldset>, and an answer is a radio's value. The service
refuses anything else, and quiz_report.py reports in this order. To give
another quiz the poll, add 'poll' to its row and copy the poll's markup
from Doe's page; {**EXIT_POLL, 'community': {...}} swaps one question.
"""

EXIT_POLL = {
    'community': {'choices': ('dgg', 'jstlk', 'other'), 'text': True},
    'found': {'choices': ('stream', 'discord', 'other'), 'text': True},
    # "Under 25" on purpose: it never records that a reader is a minor.
    'age': {'choices': ('under-25', '25-34', '35-up'), 'text': False},
    'gender': {'choices': ('male', 'female', 'nonbinary-other'), 'text': False},
    'education': {'choices': ('high-school', 'college', 'other'), 'text': True},
}

QUIZZES = {
    'doe-v-bonnell': {
        'questions': (
            'recorded', 'permission', 'revenge', 'posted', 'real-rose',
            'minor', 'april-2022', 'sworn-later', 'log', 'credible',
        ),
        'types': (
            'burnt-bridge', 'doe-fan', 'knower', 'destiny-fan', 'dgger',
            'fence-sitter', 'made-for-you',
        ),
        # ARTIFICIAL: one made-up result per type, added 2026-11-27. See
        # result_seed above; 0 removes it.
        'result_seed': 1,
        'poll': EXIT_POLL,
    },
    # Ten questions, cut by Key on 2026-12-13 from a draft of thirteen.
    'depp-v-heard': {
        'questions': (
            'falsity', 'heard-abuser', 'police', 'staged', 'heard-tape',
            'depp-tape', 'finger', 'charity', 'pirates', 'aquaman',
        ),
        'types': (
            'justice-for-johnny', 'depp-fan', 'knower', 'heard-fan',
            'stand-with-amber', 'fence-sitter', 'made-for-you',
        ),
        # ARTIFICIAL, as for Doe. See result_seed above; 0 removes it.
        'result_seed': 1,
    },
    # The eighteen after those, added 2026-12-27, all from one generator
    # outside the repo. result_seed is ARTIFICIAL in each, as for Doe.
    'commonwealth-v-clancy': {
        'questions': (
            'burden', 'concede', 'searches', 'day-before', 'voice',
            'state-experts', 'split', 'walk-free', 'enough', 'cleared',
        ),
        'types': (
            'holdout', 'leans-commonwealth', 'knower', 'leans-clancy',
            'one-of-the-eleven', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'commonwealth-v-read': {
        'questions': (
            'convicted', 'i-hit-him', 'homicide', 'house-search',
            'cold-search', 'fired', 'dog-dna', 'arcca', 'first-jury',
            'intent',
        ),
        'types': (
            'justice-for-john', 'leans-commonwealth', 'knower',
            'leans-read', 'free-karen-read', 'fence-sitter',
            'made-for-you',
        ),
        'result_seed': 1,
    },
    'gambia-v-myanmar': {
        'questions': (
            'found', 'unanimous', 'own-people', 'suu-kyi', 'facebook',
            'let-in', 'soldiers', 'arsa', 'conditions', 'president',
        ),
        'types': (
            'gambias-table', 'leans-gambia', 'knower', 'leans-myanmar',
            'myanmars-table', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'graham-v-umg': {
        'questions': (
            'lamar', 'thrown-out', 'true', 'own-song', 'untouchable',
            'two-of-three', 'take-down', 'evidence', 'bots', 'super-bowl',
        ),
        'types': (
            'drake-n-driver', 'drake-fan', 'knower', 'umg-defender',
            'they-not-like-us', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'lafferty-v-jones': {
        'questions': (
            'jury', 'happened', 'sales', 'own-order', 'names', 'speech',
            'testify', 'cut', 'bankruptcy', 'onion',
        ),
        'types': (
            'with-the-families', 'leans-families', 'knower', 'leans-jones',
            'infowarrior', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'lively-v-wayfarer': {
        'questions': (
            'not-harassed', 'campaign', 'their-suit', 'claims-left',
            'settlement', 'fees', 'seventeen', 'her-cut', 'vanzan',
            'reprimand',
        ),
        'types': (
            'team-blake', 'lively-fan', 'knower', 'baldoni-fan',
            'team-justin', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'musk-v-altman': {
        'questions': (
            'no-promise', 'in-writing', 'control', 'journal', 'term-sheet',
            'how-much', 'fraud', 'trust', 'money', 'over',
        ),
        'types': (
            'owns-a-cybertruck', 'musk-fan', 'knower', 'openai-fan',
            'ask-chatgpt', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'people-v-mangione': {
        'questions': (
            'admitted', 'death-penalty', 'life', 'terrorism',
            'constitution', 'state-murder', 'own-win', 'gun-in', 'bag-out',
            'officials',
        ),
        'types': (
            'concerned-healthcare-ceo', 'leans-people', 'knower',
            'leans-mangione', 'free-luigi', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'prosecutor-v-duterte': {
        'questions': (
            'convicted', 'death-squad', 'written-order', 'neutralize',
            'left-court', 'all-killings', 'torture', 'khan', 'fit',
            'elected',
        ),
        'types': (
            'stop-the-killings', 'leans-prosecution', 'knower',
            'leans-duterte', 'diehard-supporter', 'fence-sitter',
            'made-for-you',
        ),
        'result_seed': 1,
    },
    'south-africa-v-israel': {
        'questions': (
            'ruled', 'plausible', 'ceasefire', 'rafah', 'own-judge',
            'throw-out', 'hostages', 'warrants', 'hunger', '2029',
        ),
        'types': (
            'mumbles-free-palestine', 'leans-south-africa', 'knower',
            'leans-israel', 'idfs-strongest-soldier', 'fence-sitter',
            'made-for-you',
        ),
        'result_seed': 1,
    },
    'state-v-chauvin': {
        'questions': (
            'homicide', 'overdose', 'neck', 'meant-to', 'chief',
            'admitted', 'teen', 'three-counts', 'settlement', 'juror-52',
        ),
        'types': (
            'justice-for-floyd', 'leans-state', 'knower', 'leans-chauvin',
            'back-the-blue', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'state-v-murdaugh': {
        'questions': (
            'stands', 'not-enough', 'kennels', 'guns', 'blood', 'roadside',
            'clerk-crime', 'dna', 'money', 'free',
        ),
        'types': (
            'team-waters', 'leans-state', 'knower', 'leans-murdaugh',
            'team-harpootlian', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'state-v-robinson': {
        'questions': (
            'found', 'all-counts', 'bullet', 'messages', 'someone-else',
            'dna', 'death', 'politics', 'contempt', 'daughter',
        ),
        'types': (
            'prosecution-table', 'leans-state', 'knower', 'leans-defense',
            'defense-table', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'tiktok-v-garland': {
        'questions': (
            'users', 'every-justice', 'propaganda', 'secret',
            'first-amendment', 'dark', 'first-ban', 'extension',
            'still-owns', 'sale-suit',
        ),
        'types': (
            'tiktok-streak', 'tiktok-fan', 'knower', 'leans-government',
            'refuses-to-believe-him', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'trump-v-barbara': {
        'questions': (
            'ruled', 'six', 'take-away', 'casa', 'one-judge',
            'every-court', 'overrule', 'congress', 'second-order',
            'deport',
        ),
        'types': (
            'delivery-room-bouncer', 'leans-government', 'knower',
            'leans-families', 'soil-enthusiast', 'fence-sitter',
            'made-for-you',
        ),
        'result_seed': 1,
    },
    'united-states-v-abrego-garcia': {
        'questions': (
            'mistake', 'trafficking', 'gang-charge', 'gang-judge',
            'innocent', 'proved', 'bring-back', 'memo', 'orders',
            'second-time',
        ),
        'types': (
            'part-time-ice', 'leans-government', 'knower', 'leans-abrego',
            'bring-him-home', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'united-states-v-combs': {
        'questions': (
            'trafficking', 'anything', 'forced', 'violent', 'acquitted',
            'definition', 'leak', 'jail-notes', 'minors', 'less',
        ),
        'types': (
            'tupac-fan', 'leans-prosecution', 'knower', 'leans-combs',
            'baby-oil', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
    'united-states-v-google': {
        'questions': (
            'monopolist', 'chrome', 'still-pay', 'billions', 'best',
            'chats', 'check', 'every-claim', 'gemini', 'on-hold',
        ),
        'types': (
            'bing-chilling', 'leans-government', 'knower', 'google-fan',
            'im-feeling-lucky', 'fence-sitter', 'made-for-you',
        ),
        'result_seed': 1,
    },
}

QUIZ_CHOICES = ('yes', 'unsure', 'no')
