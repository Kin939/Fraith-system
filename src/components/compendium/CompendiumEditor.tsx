import React, { useEffect, useState } from 'react';
import { Plus, Save, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  COMPENDIUM_META,
  type CompendiumCustomRow,
  type CompendiumKind,
  type CompendiumResponse,
} from '../../lib/compendium';
import { useCampaignStore } from '../../lib/store';

interface TraitDraft {
  name: string;
  text: string;
}

interface CompendiumEditorProps {
  kind: CompendiumKind;
  editing: CompendiumCustomRow | null;
  onClose: () => void;
  onSaved: (response: CompendiumResponse) => void;
}

const EMPTY_TRAITS: TraitDraft[] = [{ name: '', text: '' }];

export const CompendiumEditor: React.FC<CompendiumEditorProps> = ({
  kind,
  editing,
  onClose,
  onSaved,
}) => {
  const pushToast = useCampaignStore((s) => s.pushToast);
  const meta = COMPENDIUM_META[kind];

  const [name, setName] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [source, setSource] = useState('Homebrew');
  const [subtitle, setSubtitle] = useState('');
  const [description, setDescription] = useState('');
  const [traits, setTraits] = useState<TraitDraft[]>(EMPTY_TRAITS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing) {
      setName('');
      setNameEn('');
      setSource('Homebrew');
      setSubtitle('');
      setDescription('');
      setTraits(EMPTY_TRAITS);
      return;
    }
    setName(editing.name);
    setNameEn(editing.nameEn);
    setSource(editing.source || 'Homebrew');
    setSubtitle(editing.subtitle);
    setDescription(editing.description);
    setTraits(
      editing.traits.length > 0
        ? editing.traits.map((trait) => ({ name: trait.name, text: trait.text }))
        : EMPTY_TRAITS
    );
  }, [editing, kind]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  const updateTrait = (index: number, patch: Partial<TraitDraft>) => {
    setTraits((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const handleSave = async () => {
    if (!name.trim()) {
      setError('Укажите название');
      return;
    }
    setSaving(true);
    setError(null);
    const body = {
      kind,
      name: name.trim(),
      nameEn: nameEn.trim(),
      source: source.trim() || 'Homebrew',
      subtitle: subtitle.trim(),
      description: description.trim(),
      traits: traits
        .map((trait) => ({ name: trait.name.trim(), text: trait.text.trim() }))
        .filter((trait) => trait.name.length > 0),
    };
    try {
      const response = editing
        ? await apiFetch<CompendiumResponse>(`/api/dm/compendium/${editing.id}`, {
            method: 'PUT',
            body: JSON.stringify(body),
          })
        : await apiFetch<CompendiumResponse>('/api/dm/compendium', {
            method: 'POST',
            body: JSON.stringify(body),
          });
      onSaved({ custom: response.custom, obtained: response.obtained });
      pushToast({
        title: editing ? 'Запись обновлена' : 'Запись добавлена',
        message: `«${body.name}» доступна всей группе`,
        variant: 'success',
      });
      onClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Попробуйте ещё раз';
      setError(message);
      pushToast({ title: 'Не удалось сохранить', message, variant: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-start justify-center overflow-y-auto p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div className="rim-card w-full max-w-2xl my-8" role="dialog" aria-modal="true">
        <header className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border">
          <h2 className="text-sm font-medium text-text">
            {editing ? `Изменить: ${editing.name}` : meta.newLabel}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="w-8 h-8 flex items-center justify-center border border-border text-muted hover:text-text transition-colors"
            title="Закрыть"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </header>

        <div className="p-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 block">
              <span className="text-xs text-secondary">Название *</span>
              <input
                className="anime-input w-full"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Например, Сердце зимы"
                maxLength={120}
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-xs text-secondary">Название (англ.)</span>
              <input
                className="anime-input w-full font-mono text-xs"
                value={nameEn}
                onChange={(event) => setNameEn(event.target.value)}
                placeholder="Heart of Winter"
                maxLength={120}
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-xs text-secondary">Источник</span>
              <input
                className="anime-input w-full"
                value={source}
                onChange={(event) => setSource(event.target.value)}
                placeholder="Homebrew"
                maxLength={40}
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-xs text-secondary">{meta.subtitleLabel}</span>
              <input
                className="anime-input w-full"
                value={subtitle}
                onChange={(event) => setSubtitle(event.target.value)}
                placeholder={
                  kind === 'artifact'
                    ? 'Легендарный · требует настройки'
                    : kind === 'race'
                      ? 'Средний'
                      : 'Навыки и инструменты'
                }
                maxLength={120}
              />
            </label>
          </div>

          <label className="space-y-1 block">
            <span className="text-xs text-secondary">Описание</span>
            <textarea
              className="anime-input w-full min-h-[96px]"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Основной текст записи"
              maxLength={4000}
            />
          </label>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs text-secondary">Особенности</span>
              <button
                type="button"
                onClick={() =>
                  setTraits((prev) =>
                    prev.length >= 12 ? prev : [...prev, { name: '', text: '' }]
                  )
                }
                className="flex items-center gap-1 h-7 px-2 border border-border text-xs text-secondary hover:text-text transition-colors"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                Добавить
              </button>
            </div>
            {traits.map((trait, index) => (
              <div key={index} className="flex items-start gap-2">
                <div className="flex-1 grid gap-2 sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)]">
                  <input
                    className="anime-input w-full"
                    value={trait.name}
                    onChange={(event) => updateTrait(index, { name: event.target.value })}
                    placeholder="Название особенности"
                    maxLength={80}
                  />
                  <input
                    className="anime-input w-full"
                    value={trait.text}
                    onChange={(event) => updateTrait(index, { text: event.target.value })}
                    placeholder="Что она делает"
                    maxLength={600}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setTraits((prev) => prev.filter((_, i) => i !== index))}
                  className="w-9 h-9 shrink-0 flex items-center justify-center border border-border text-muted hover:text-negative transition-colors"
                  title="Убрать особенность"
                >
                  <X className="w-3.5 h-3.5" strokeWidth={1.5} />
                </button>
              </div>
            ))}
          </div>

          {error ? <p className="text-xs text-negative">{error}</p> : null}
        </div>

        <footer className="flex items-center justify-end gap-2 px-4 py-3 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="h-9 px-3 border border-border text-sm text-secondary hover:text-text transition-colors"
          >
            Отмена
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="h-9 px-3 flex items-center gap-2 border border-primary/60 bg-primary/15 text-sm text-text hover:bg-primary/25 transition-colors disabled:opacity-60"
          >
            <Save className="w-4 h-4" strokeWidth={1.5} />
            {saving ? 'Сохраняем…' : 'Сохранить'}
          </button>
        </footer>
      </div>
    </div>
  );
};
