export const DEFAULT_STORE_PROFILE = {
  store_name: 'Dociê Confeitaria Artesanal',
  store_type: 'CONFEITARIA',
  store_subtitle: 'Confeitaria artesanal',
  store_description:
    'Doces preparados em pequenos lotes diários com chocolate nobre, frutas frescas e receitas autorais.',
  logo_url: null,
  theme_preset: 'patisserie',
  theme_accent: null,
  theme_radius: 'medium',
  theme_font_style: 'editorial',
};

export const STORE_TYPE_META = {
  CONFEITARIA: {
    label: 'Confeitaria / Doceria',
    subtitle: 'Confeitaria artesanal',
    description:
      'Doces preparados em pequenos lotes diários com chocolate nobre, frutas frescas e receitas autorais.',
    searchPlaceholder: 'Buscar brigadeiro, bolo, brownie...',
    emptyBagText:
      'Escolha seus doces favoritos ao lado para calcular a entrega do bairro e finalizar o pedido.',
    suggestedPreset: 'patisserie',
  },
  PADARIA: {
    label: 'Padaria / Boulangerie',
    subtitle: 'Pães de fermentação natural',
    description:
      'Fornadas frescas ao longo do dia com pães artesanais, folhados amanteigados e cafés especiais.',
    searchPlaceholder: 'Buscar pão, croissant, baguete...',
    emptyBagText:
      'Adicione itens da fornada ao lado para calcular a entrega do bairro e finalizar o pedido.',
    suggestedPreset: 'boulangerie',
  },
  CAFETERIA: {
    label: 'Cafeteria / Bistro',
    subtitle: 'Cafés especiais e cozinha',
    description:
      'Grãos selecionados, bebidas geladas, brunches e acompanhamentos feitos na hora.',
    searchPlaceholder: 'Buscar café, toast, bolo...',
    emptyBagText:
      'Adicione bebidas e acompanhamentos à sacola para calcular a entrega do bairro.',
    suggestedPreset: 'boulangerie',
  },
  HAMBURGUERIA: {
    label: 'Hamburgueria / Smash',
    subtitle: 'Burgers artesanais na chapa',
    description:
      'Blends selecionados, pão brioche selado na manteiga, molhos da casa e batatas crocantes.',
    searchPlaceholder: 'Buscar burger, combo, batata...',
    emptyBagText:
      'Escolha seus burgers e acompanhamentos ao lado para calcular a entrega e finalizar o pedido.',
    suggestedPreset: 'obsidian',
  },
  PIZZARIA: {
    label: 'Pizzaria / Forno',
    subtitle: 'Massa de longa fermentação',
    description:
      'Massas abertas na mão, molho de tomate italiano e assamento rápido em alta temperatura.',
    searchPlaceholder: 'Buscar pizza, borda, bebida...',
    emptyBagText:
      'Monte seu pedido ao lado para calcular a entrega do bairro e aplicar cupons.',
    suggestedPreset: 'forno',
  },
  RESTAURANTE: {
    label: 'Restaurante / Cozinha',
    subtitle: 'Cozinha autoral e pratos do dia',
    description:
      'Refeições preparadas na hora com ingredientes frescos e porções equilibradas para entrega.',
    searchPlaceholder: 'Buscar prato, entrada, bebida...',
    emptyBagText:
      'Escolha seus pratos ao lado para calcular a taxa de entrega e finalizar o pedido.',
    suggestedPreset: 'bistro',
  },
  ACAI_SORVETERIA: {
    label: 'Açaí & Sorveteria',
    subtitle: 'Gelatos e tigelas artesanais',
    description:
      'Açaí cremoso, gelatos de frutas naturais e coberturas preparadas diariamente.',
    searchPlaceholder: 'Buscar açaí, gelato, cobertura...',
    emptyBagText:
      'Adicione seus sabores e complementos à sacola para calcular a entrega.',
    suggestedPreset: 'gelateria',
  },
  MERCADO_EMPORIO: {
    label: 'Empório / Mercearia',
    subtitle: 'Selecionados do empório',
    description:
      'Produtos artesanais, queijos, antepastos, bebidas e itens selecionados para sua despensa.',
    searchPlaceholder: 'Buscar produto no empório...',
    emptyBagText:
      'Adicione produtos à sacola para calcular a entrega do seu bairro.',
    suggestedPreset: 'bistro',
  },
  OUTRO: {
    label: 'Outro segmento',
    subtitle: 'Loja online e delivery',
    description:
      'Catálogo atualizado em tempo real com entrega rápida por bairro e pagamento facilitado.',
    searchPlaceholder: 'Buscar no cardápio...',
    emptyBagText:
      'Escolha seus itens ao lado para calcular a entrega do bairro e finalizar o pedido.',
    suggestedPreset: 'patisserie',
  },
};

export const THEME_PRESETS = {
  patisserie: {
    id: 'patisserie',
    name: 'Patisserie Cassis',
    description: 'Porcelana fria, tinta espresso e destaque cassis.',
    mode: 'light',
    tokens: {
      '--bg': '#fafafa',
      '--surface': '#ffffff',
      '--surface-alt': '#f3f1ef',
      '--border': '#e6e2df',
      '--border-strong': '#d4ceca',
      '--ink': '#1c1513',
      '--ink-muted': '#685f5b',
      '--accent': '#5a1e2d',
      '--accent-hover': '#441421',
      '--accent-soft': '#f7eff1',
      '--sidebar-bg': '#1c1513',
      '--sidebar-hover': '#2c221f',
    },
  },
  boulangerie: {
    id: 'boulangerie',
    name: 'Boulangerie Caramelo',
    description: 'Trigo claro, grafite quente e caramelo tostado.',
    mode: 'light',
    tokens: {
      '--bg': '#f9f6f1',
      '--surface': '#ffffff',
      '--surface-alt': '#f1ebe2',
      '--border': '#e5ddd2',
      '--border-strong': '#d2c7b8',
      '--ink': '#231b15',
      '--ink-muted': '#6c5f53',
      '--accent': '#9c5221',
      '--accent-hover': '#7d4017',
      '--accent-soft': '#fbf0e8',
      '--sidebar-bg': '#231b15',
      '--sidebar-hover': '#352921',
    },
  },
  bistro: {
    id: 'bistro',
    name: 'Bistrô Sálvia',
    description: 'Pedra clara com verde oliva botânico.',
    mode: 'light',
    tokens: {
      '--bg': '#f6f8f6',
      '--surface': '#ffffff',
      '--surface-alt': '#edf1ed',
      '--border': '#dde4dd',
      '--border-strong': '#c6d1c7',
      '--ink': '#17211b',
      '--ink-muted': '#57655c',
      '--accent': '#2c5e43',
      '--accent-hover': '#204832',
      '--accent-soft': '#ecf5ef',
      '--sidebar-bg': '#17211b',
      '--sidebar-hover': '#24332a',
    },
  },
  forno: {
    id: 'forno',
    name: 'Forno Terracota',
    description: 'Linho neutro com tomate assado e carvão.',
    mode: 'light',
    tokens: {
      '--bg': '#faf7f5',
      '--surface': '#ffffff',
      '--surface-alt': '#f2ece8',
      '--border': '#e7ddd7',
      '--border-strong': '#d5c7be',
      '--ink': '#211614',
      '--ink-muted': '#6d5c58',
      '--accent': '#b8332a',
      '--accent-hover': '#93251e',
      '--accent-soft': '#fdf0ef',
      '--sidebar-bg': '#211614',
      '--sidebar-hover': '#332320',
    },
  },
  gelateria: {
    id: 'gelateria',
    name: 'Gelateria Açaí',
    description: 'Porcelana lavanda com destaque ameixa profunda.',
    mode: 'light',
    tokens: {
      '--bg': '#f9f7fb',
      '--surface': '#ffffff',
      '--surface-alt': '#f1edf6',
      '--border': '#e5deed',
      '--border-strong': '#d0c4de',
      '--ink': '#1d1526',
      '--ink-muted': '#655a72',
      '--accent': '#63297a',
      '--accent-hover': '#4d1e60',
      '--accent-soft': '#f5eef9',
      '--sidebar-bg': '#1d1526',
      '--sidebar-hover': '#2d213b',
    },
  },
  obsidian: {
    id: 'obsidian',
    name: 'Obsidian Noturno',
    description: 'Tema escuro de alto contraste com cobre quente.',
    mode: 'dark',
    tokens: {
      '--bg': '#121110',
      '--surface': '#1b1918',
      '--surface-alt': '#252220',
      '--border': '#302c29',
      '--border-strong': '#433d38',
      '--ink': '#f5f2ef',
      '--ink-muted': '#b3aaa2',
      '--accent': '#d97745',
      '--accent-hover': '#c46331',
      '--accent-soft': '#2c1e17',
      '--sidebar-bg': '#0c0b0a',
      '--sidebar-hover': '#1c1917',
    },
  },
};

const LIGHT_SEMANTIC_TOKENS = {
  '--green': '#2e5a44',
  '--green-soft': '#eef4f0',
  '--gold': '#8e5b1e',
  '--gold-soft': '#faf3e8',
  '--red': '#96292e',
  '--red-soft': '#fceff0',
  '--blue': '#2b4c7e',
  '--blue-soft': '#eef3fa',
  '--purple': '#5b3e7a',
  '--purple-soft': '#f3eff8',
  '--teal': '#1f5e66',
  '--teal-soft': '#ecf5f6',
};

const DARK_SEMANTIC_TOKENS = {
  '--green': '#73c095',
  '--green-soft': '#182b21',
  '--gold': '#e5b769',
  '--gold-soft': '#2c2315',
  '--red': '#f08a8e',
  '--red-soft': '#311a1c',
  '--blue': '#8ab4f8',
  '--blue-soft': '#192438',
  '--purple': '#c5a5eb',
  '--purple-soft': '#261c33',
  '--teal': '#6ccad4',
  '--teal-soft': '#15292d',
};

export const THEME_RADIUS_OPTIONS = {
  sharp: { id: 'sharp', label: 'Reto', radius: '4px', radiusSm: '3px' },
  medium: { id: 'medium', label: 'Equilibrado', radius: '10px', radiusSm: '6px' },
  soft: { id: 'soft', label: 'Arredondado', radius: '16px', radiusSm: '10px' },
};

export const THEME_FONT_OPTIONS = {
  editorial: {
    id: 'editorial',
    label: 'Editorial Serif',
    display: "'Cormorant Garamond', Georgia, serif",
    sans: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  },
  modern: {
    id: 'modern',
    label: 'Moderno Sans',
    display: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    sans: "'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  },
};

function hexToRgb(hex) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return null;
  const num = Number.parseInt(clean, 16);
  if (Number.isNaN(num)) return null;
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function rgbToHex({ r, g, b }) {
  const toHex = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function mixHex(hexA, hexB, weightB) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a || !b) return hexA;
  return rgbToHex({
    r: a.r * (1 - weightB) + b.r * weightB,
    g: a.g * (1 - weightB) + b.g * weightB,
    b: a.b * (1 - weightB) + b.b * weightB,
  });
}

export function applyStoreTheme(profile = DEFAULT_STORE_PROFILE) {
  if (typeof document === 'undefined') return;

  const preset = THEME_PRESETS[profile?.theme_preset] || THEME_PRESETS.patisserie;
  const radiusOpt = THEME_RADIUS_OPTIONS[profile?.theme_radius] || THEME_RADIUS_OPTIONS.medium;
  const fontOpt = THEME_FONT_OPTIONS[profile?.theme_font_style] || THEME_FONT_OPTIONS.editorial;

  const tokens = {
    ...(preset.mode === 'dark' ? DARK_SEMANTIC_TOKENS : LIGHT_SEMANTIC_TOKENS),
    ...preset.tokens,
  };

  if (profile?.theme_accent && /^#[0-9a-fA-F]{6}$/.test(profile.theme_accent)) {
    const customAccent = profile.theme_accent.toLowerCase();
    tokens['--accent'] = customAccent;
    tokens['--accent-hover'] = mixHex(customAccent, '#000000', 0.22);
    tokens['--accent-soft'] =
      preset.mode === 'dark'
        ? mixHex(customAccent, '#1b1918', 0.82)
        : mixHex(customAccent, '#ffffff', 0.9);
  }

  tokens['--radius'] = radiusOpt.radius;
  tokens['--radius-sm'] = radiusOpt.radiusSm;
  tokens['--font-display'] = fontOpt.display;
  tokens['--font-sans'] = fontOpt.sans;

  const root = document.documentElement;
  for (const [key, value] of Object.entries(tokens)) {
    root.style.setProperty(key, value);
  }
  root.setAttribute('data-theme-mode', preset.mode);

  const storeName = (profile?.store_name || DEFAULT_STORE_PROFILE.store_name).trim();
  const subtitle = (profile?.store_subtitle || '').trim();
  document.title = subtitle ? `${storeName} — ${subtitle}` : storeName;
}
