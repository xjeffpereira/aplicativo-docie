export const STORE_TYPES = [
  'CONFEITARIA',
  'PADARIA',
  'CAFETERIA',
  'HAMBURGUERIA',
  'PIZZARIA',
  'RESTAURANTE',
  'ACAI_SORVETERIA',
  'MERCADO_EMPORIO',
  'OUTRO',
];

export const THEME_PRESETS = [
  'patisserie',
  'boulangerie',
  'bistro',
  'forno',
  'gelateria',
  'obsidian',
];

export const THEME_RADII = ['sharp', 'medium', 'soft'];
export const THEME_FONTS = ['editorial', 'modern'];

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

function sanitizeProfileRow(row) {
  if (!row) return { ...DEFAULT_STORE_PROFILE };
  return {
    store_name: row.store_name || DEFAULT_STORE_PROFILE.store_name,
    store_type: STORE_TYPES.includes(row.store_type)
      ? row.store_type
      : DEFAULT_STORE_PROFILE.store_type,
    store_subtitle: row.store_subtitle || DEFAULT_STORE_PROFILE.store_subtitle,
    store_description: row.store_description || DEFAULT_STORE_PROFILE.store_description,
    logo_url: row.logo_url || null,
    theme_preset: THEME_PRESETS.includes(row.theme_preset)
      ? row.theme_preset
      : DEFAULT_STORE_PROFILE.theme_preset,
    theme_accent: row.theme_accent || null,
    theme_radius: THEME_RADII.includes(row.theme_radius)
      ? row.theme_radius
      : DEFAULT_STORE_PROFILE.theme_radius,
    theme_font_style: THEME_FONTS.includes(row.theme_font_style)
      ? row.theme_font_style
      : DEFAULT_STORE_PROFILE.theme_font_style,
  };
}

/**
 * Fetch public branding and theme configuration (never exposes PIX keys or admin secrets).
 */
export async function getPublicStoreProfile(db, tenantId = 1) {
  try {
    const { rows } = await db.query(
      `SELECT store_name, store_type, store_subtitle, store_description,
              logo_url, theme_preset, theme_accent, theme_radius, theme_font_style
       FROM store_settings
       WHERE tenant_id = $1
       LIMIT 1`,
      [tenantId]
    );
    return sanitizeProfileRow(rows[0]);
  } catch (err) {
    if (err.code === '42P01' || err.code === '42703') {
      return { ...DEFAULT_STORE_PROFILE };
    }
    throw err;
  }
}

/**
 * Validate and persist store branding, store type, logo, and theme settings.
 */
export async function updateStoreProfile(db, payload = {}, tenantId = 1) {
  const storeName = String(payload.storeName ?? payload.store_name ?? '').trim();
  if (!storeName) {
    const err = new Error('O nome da loja é obrigatório.');
    err.status = 400;
    throw err;
  }
  if (storeName.length > 120) {
    const err = new Error('O nome da loja deve ter no máximo 120 caracteres.');
    err.status = 400;
    throw err;
  }

  const storeType = String(payload.storeType ?? payload.store_type ?? 'CONFEITARIA')
    .trim()
    .toUpperCase();
  if (!STORE_TYPES.includes(storeType)) {
    const err = new Error('Tipo de loja inválido.');
    err.status = 400;
    throw err;
  }

  const storeSubtitle = String(
    payload.storeSubtitle ?? payload.store_subtitle ?? DEFAULT_STORE_PROFILE.store_subtitle
  )
    .trim()
    .slice(0, 120);

  const storeDescription = String(
    payload.storeDescription ?? payload.store_description ?? DEFAULT_STORE_PROFILE.store_description
  )
    .trim()
    .slice(0, 500);

  const rawLogo = payload.logoUrl ?? payload.logo_url;
  let logoUrl = null;
  if (rawLogo !== undefined && rawLogo !== null && String(rawLogo).trim() !== '') {
    const cleanLogo = String(rawLogo).trim();
    if (cleanLogo.length > 500 || !/^(\/api\/uploads\/|https?:\/\/)/i.test(cleanLogo)) {
      const err = new Error('URL da logo inválida. Use /api/uploads/... ou uma URL http(s)://.');
      err.status = 400;
      throw err;
    }
    logoUrl = cleanLogo;
  }

  const themePreset = String(payload.themePreset ?? payload.theme_preset ?? 'patisserie')
    .trim()
    .toLowerCase();
  if (!THEME_PRESETS.includes(themePreset)) {
    const err = new Error('Tema selecionado inválido.');
    err.status = 400;
    throw err;
  }

  const rawAccent = payload.themeAccent ?? payload.theme_accent;
  let themeAccent = null;
  if (rawAccent !== undefined && rawAccent !== null && String(rawAccent).trim() !== '') {
    const cleanHex = String(rawAccent).trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(cleanHex)) {
      const err = new Error('Cor de destaque inválida. Use o formato hexadecimal #RRGGBB.');
      err.status = 400;
      throw err;
    }
    themeAccent = cleanHex.toLowerCase();
  }

  const themeRadius = String(payload.themeRadius ?? payload.theme_radius ?? 'medium')
    .trim()
    .toLowerCase();
  if (!THEME_RADII.includes(themeRadius)) {
    const err = new Error('Estilo de bordas inválido.');
    err.status = 400;
    throw err;
  }

  const themeFontStyle = String(
    payload.themeFontStyle ?? payload.theme_font_style ?? 'editorial'
  )
    .trim()
    .toLowerCase();
  if (!THEME_FONTS.includes(themeFontStyle)) {
    const err = new Error('Estilo de tipografia inválido.');
    err.status = 400;
    throw err;
  }

  const { rows } = await db.query(
    `INSERT INTO store_settings (
      store_name, store_type, store_subtitle, store_description,
      logo_url, theme_preset, theme_accent, theme_radius, theme_font_style, tenant_id, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
    ON CONFLICT (tenant_id) DO UPDATE SET
      store_name = EXCLUDED.store_name,
      store_type = EXCLUDED.store_type,
      store_subtitle = EXCLUDED.store_subtitle,
      store_description = EXCLUDED.store_description,
      logo_url = EXCLUDED.logo_url,
      theme_preset = EXCLUDED.theme_preset,
      theme_accent = EXCLUDED.theme_accent,
      theme_radius = EXCLUDED.theme_radius,
      theme_font_style = EXCLUDED.theme_font_style,
      updated_at = NOW()
    RETURNING store_name, store_type, store_subtitle, store_description,
              logo_url, theme_preset, theme_accent, theme_radius, theme_font_style`,
    [
      storeName,
      storeType,
      storeSubtitle || DEFAULT_STORE_PROFILE.store_subtitle,
      storeDescription || DEFAULT_STORE_PROFILE.store_description,
      logoUrl,
      themePreset,
      themeAccent,
      themeRadius,
      themeFontStyle,
      tenantId,
    ]
  );

  return sanitizeProfileRow(rows[0]);
}
