import React, { useEffect, useRef, useState } from 'react';
import { api, resolveAssetUrl } from '../../api/client.js';
import {
  DEFAULT_STORE_PROFILE,
  STORE_TYPE_META,
  THEME_FONT_OPTIONS,
  THEME_PRESETS,
  THEME_RADIUS_OPTIONS,
  applyStoreTheme,
} from '../../utils/storeThemes.js';
import { CameraIcon, PaletteIcon, RefreshIcon } from '../Icons.jsx';

function readAndCompressLogo(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem selecionada.'));
    reader.onload = () => {
      const rawDataUrl = reader.result;
      if (file.type === 'image/gif') {
        resolve(rawDataUrl);
        return;
      }
      const img = new Image();
      img.onerror = () => resolve(rawDataUrl);
      img.onload = () => {
        const maxSize = 512;
        let { width, height } = img;
        if (width > maxSize || height > maxSize) {
          const ratio = Math.min(maxSize / width, maxSize / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const outputMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        resolve(canvas.toDataURL(outputMime, 0.88));
      };
      img.src = rawDataUrl;
    };
    reader.readAsDataURL(file);
  });
}

function toFormState(profile) {
  const src = profile || DEFAULT_STORE_PROFILE;
  return {
    storeName: src.store_name || DEFAULT_STORE_PROFILE.store_name,
    storeType: src.store_type || 'CONFEITARIA',
    storeSubtitle: src.store_subtitle || DEFAULT_STORE_PROFILE.store_subtitle,
    storeDescription: src.store_description || DEFAULT_STORE_PROFILE.store_description,
    logoUrl: src.logo_url || '',
    themePreset: src.theme_preset || 'patisserie',
    themeAccent: src.theme_accent || '',
    themeRadius: src.theme_radius || 'medium',
    themeFontStyle: src.theme_font_style || 'editorial',
  };
}

function toPreviewProfile(form) {
  return {
    store_name: form.storeName,
    store_type: form.storeType,
    store_subtitle: form.storeSubtitle,
    store_description: form.storeDescription,
    logo_url: form.logoUrl || null,
    theme_preset: form.themePreset,
    theme_accent: form.themeAccent || null,
    theme_radius: form.themeRadius,
    theme_font_style: form.themeFontStyle,
  };
}

export function StoreProfileTab({ storeProfile, onStoreProfileChange, showToast }) {
  const [form, setForm] = useState(() => toFormState(storeProfile));
  const [saving, setSaving] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const fileInputRef = useRef(null);
  const savedProfileRef = useRef(storeProfile || DEFAULT_STORE_PROFILE);

  useEffect(() => {
    savedProfileRef.current = storeProfile || DEFAULT_STORE_PROFILE;
    setForm(toFormState(storeProfile));
  }, [storeProfile]);

  useEffect(() => {
    applyStoreTheme(toPreviewProfile(form));
  }, [
    form.storeName,
    form.storeSubtitle,
    form.themePreset,
    form.themeAccent,
    form.themeRadius,
    form.themeFontStyle,
  ]);

  useEffect(() => {
    return () => {
      applyStoreTheme(savedProfileRef.current);
    };
  }, []);

  async function handleLogoUpload(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showToast('Selecione uma imagem válida (JPG, PNG, WebP ou GIF).', 'error');
      return;
    }
    try {
      setUploadingLogo(true);
      const dataUrl = await readAndCompressLogo(file);
      const res = await api.uploadMenuImage(dataUrl);
      setForm((prev) => ({ ...prev, logoUrl: res.url }));
      showToast('Logo importada com sucesso. Salve para aplicar na loja.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setUploadingLogo(false);
    }
  }

  function handleApplyTypeSuggestions() {
    const meta = STORE_TYPE_META[form.storeType] || STORE_TYPE_META.CONFEITARIA;
    setForm((prev) => ({
      ...prev,
      storeSubtitle: meta.subtitle,
      storeDescription: meta.description,
      themePreset: meta.suggestedPreset || prev.themePreset,
      themeAccent: '',
    }));
    showToast(`Textos e tema sugeridos para "${meta.label}" aplicados na prévia.`, 'info');
  }

  function handleResetPreview() {
    const saved = savedProfileRef.current;
    setForm(toFormState(saved));
    applyStoreTheme(saved);
    showToast('Alterações não salvas descartadas.', 'info');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    try {
      setSaving(true);
      const { profile } = await api.updateAdminStoreProfile(form);
      savedProfileRef.current = profile;
      if (onStoreProfileChange) onStoreProfileChange(profile);
      applyStoreTheme(profile);
      showToast('Identidade e tema da loja salvos com sucesso.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  const activePreset = THEME_PRESETS[form.themePreset] || THEME_PRESETS.patisserie;
  const activeColorInput = /^#[0-9a-fA-F]{6}$/.test(form.themeAccent)
    ? form.themeAccent
    : activePreset.tokens['--accent'];

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div className="card">
        <div className="flex-between" style={{ marginBottom: 16 }}>
          <div>
            <h2 className="flex-gap" style={{ fontSize: '1.6rem' }}>
              <PaletteIcon size={20} />
              <span>Identidade da loja</span>
            </h2>
            <p className="muted" style={{ margin: '4px 0 0' }}>
              Defina o tipo de negócio, nome, descrição e logo exibidos na vitrine pública e no cabeçalho.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={handleApplyTypeSuggestions}
          >
            Sugerir textos e tema do segmento
          </button>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Nome da loja *</label>
            <input
              className="input"
              required
              maxLength={120}
              value={form.storeName}
              onChange={(e) => setForm({ ...form, storeName: e.target.value })}
              placeholder="Ex: Dociê Confeitaria Artesanal"
            />
          </div>

          <div className="field">
            <label>Tipo de loja *</label>
            <select
              className="input"
              value={form.storeType}
              onChange={(e) => setForm({ ...form, storeType: e.target.value })}
            >
              {Object.entries(STORE_TYPE_META).map(([key, meta]) => (
                <option key={key} value={key}>
                  {meta.label}
                </option>
              ))}
            </select>
          </div>

          <div className="field field-span-2">
            <label>Subtítulo / Slogan do cabeçalho</label>
            <input
              className="input"
              maxLength={120}
              value={form.storeSubtitle}
              onChange={(e) => setForm({ ...form, storeSubtitle: e.target.value })}
              placeholder="Ex: Confeitaria artesanal"
            />
          </div>
        </div>

        <div className="field" style={{ marginTop: 12 }}>
          <label>Descrição da vitrine</label>
          <textarea
            rows={2}
            maxLength={500}
            className="input"
            value={form.storeDescription}
            onChange={(e) => setForm({ ...form, storeDescription: e.target.value })}
            placeholder="Conte em uma frase o diferencial da sua loja."
          />
        </div>

        <div className="upload-dropzone">
          <div className="flex-gap" style={{ alignItems: 'center', gap: 14 }}>
            <div className="upload-thumb-box" style={{ borderRadius: '50%' }}>
              {form.logoUrl ? (
                <img
                  src={resolveAssetUrl(form.logoUrl)}
                  alt="Logo da loja"
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                <CameraIcon size={24} />
              )}
            </div>

            <div style={{ flex: 1, minWidth: 200, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="flex-gap">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={handleLogoUpload}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={uploadingLogo}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <CameraIcon size={14} />
                  {uploadingLogo ? 'Importando logo...' : 'Importar logo'}
                </button>
                {form.logoUrl && (
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => setForm({ ...form, logoUrl: '' })}
                  >
                    Remover logo
                  </button>
                )}
              </div>
              <input
                className="input"
                value={form.logoUrl}
                onChange={(e) => setForm({ ...form, logoUrl: e.target.value })}
                placeholder="Ou cole a URL da logo (https://...)"
              />
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div style={{ marginBottom: 16 }}>
          <h2 style={{ fontSize: '1.6rem' }}>Configuração de tema (pré-visualização ao vivo)</h2>
          <p className="muted" style={{ margin: '4px 0 0' }}>
            Clique em um tema para testar as cores e personalize o destaque, bordas e tipografia.
          </p>
        </div>

        <div className="theme-preset-grid">
          {Object.values(THEME_PRESETS).map((preset) => {
            const isSelected = form.themePreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                className={`theme-preset-card ${isSelected ? 'active' : ''}`}
                onClick={() =>
                  setForm((prev) => ({
                    ...prev,
                    themePreset: preset.id,
                    themeAccent: '',
                  }))
                }
              >
                <div className="theme-swatches" aria-hidden="true">
                  <span style={{ background: preset.tokens['--bg'] }} />
                  <span style={{ background: preset.tokens['--surface'] }} />
                  <span style={{ background: preset.tokens['--ink'] }} />
                  <span style={{ background: preset.tokens['--accent'] }} />
                </div>
                <strong>{preset.name}</strong>
                <span className="muted" style={{ fontSize: '0.78rem' }}>
                  {preset.description}
                </span>
              </button>
            );
          })}
        </div>

        <div className="form-grid" style={{ marginTop: 18 }}>
          <div className="field">
            <label>Cor de destaque personalizada</label>
            <div className="color-picker-row">
              <input
                type="color"
                aria-label="Selecionar cor de destaque"
                value={activeColorInput}
                onChange={(e) => setForm({ ...form, themeAccent: e.target.value })}
                className="color-swatch-input"
              />
              <input
                className="input"
                value={form.themeAccent}
                onChange={(e) => setForm({ ...form, themeAccent: e.target.value })}
                placeholder={`Padrão do tema (${activePreset.tokens['--accent']})`}
              />
              {form.themeAccent && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setForm({ ...form, themeAccent: '' })}
                >
                  Padrão
                </button>
              )}
            </div>
          </div>

          <div className="field">
            <label>Estilo de cantos (bordas)</label>
            <select
              className="input"
              value={form.themeRadius}
              onChange={(e) => setForm({ ...form, themeRadius: e.target.value })}
            >
              {Object.values(THEME_RADIUS_OPTIONS).map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label} ({opt.radius})
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label>Tipografia dos títulos</label>
            <select
              className="input"
              value={form.themeFontStyle}
              onChange={(e) => setForm({ ...form, themeFontStyle: e.target.value })}
            >
              {Object.values(THEME_FONT_OPTIONS).map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div
          className="flex-between"
          style={{ marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--border)' }}
        >
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleResetPreview}
            disabled={saving}
          >
            <RefreshIcon size={15} />
            Descartar prévia
          </button>

          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Salvando...' : 'Salvar identidade e tema'}
          </button>
        </div>
      </div>
    </form>
  );
}
