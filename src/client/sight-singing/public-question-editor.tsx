import { useState } from 'react';
import { useMessages } from '../../i18n';
import { attachmentAccept } from '../../shared/attachments';
import { SIGHT_SINGING_QUESTION_NAME_MAX_LENGTH, SIGHT_SINGING_SCORE_MAX_BYTES } from '../../shared/sight-singing';
import { diagnosticFetch } from '../diagnostics/diagnostics';
import { publishedPath } from './read';
import { preparePublicScore, type PublicQuestion } from './public-catalog';

export function PublicQuestionEditor({ choirId, userId, selected, onSaved }: {
  choirId: string; userId: string; selected?: PublicQuestion; onSaved: () => void;
}) {
  const t = useMessages('practice');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [id] = useState(() => crypto.randomUUID());
  const save = async (form?: HTMLFormElement) => {
    const headers: Record<string, string> = { 'x-same-page-owner-user-id': userId };
    let parsing = !!form;
    setBusy(true);
    setError('');
    try {
      let body: FormData | string;
      if (form) {
        const data = new FormData(form);
        const file = data.get('file');
        if (!(file instanceof File) || !file.size || file.size > SIGHT_SINGING_SCORE_MAX_BYTES) throw new Error();
        const { last, parts } = preparePublicScore(new Uint8Array(await file.arrayBuffer()));
        if (!parts.length) { setError(t('sight.noMelody')); return; }
        data.set('fields', JSON.stringify({ title: data.get('title'), first: 0, last, tracks: parts.map(part => Number(part.id)),
          expectedVersion: null, publication: 'official' }));
        data.delete('title');
        body = data;
      } else {
        headers['content-type'] = 'application/json';
        body = JSON.stringify({ editToken: selected?.editToken });
      }
      parsing = false;
      const response = await diagnosticFetch(`${publishedPath(choirId)}/${form ? id : selected?.id}?audience=public`,
        { method: form ? 'PUT' : 'DELETE', headers, body });
      if (!response.ok) throw new Error();
      onSaved();
    } catch { setError(t(parsing ? 'sight.invalidSourceFile' : form ? 'sight.publishError' : 'sight.deleteQuestionFailed')); }
    finally { setBusy(false); }
  };
  return <div className="public-question-editor">
    {selected && confirming ? <>
      <p>{t('sight.deleteQuestionConfirm', { title: selected.title })}</p>
      <button className="secondary-button" disabled={busy} onClick={() => setConfirming(false)}>{t('cancel')}</button>
      <button className="primary-button destructive-button" disabled={busy} onClick={() => void save()}>{t('sight.deleteQuestion')}</button>
    </> : <>
      <form onSubmit={event => { event.preventDefault(); void save(event.currentTarget); }}>
        <label>{t('sight.name')}<input name="title" required maxLength={SIGHT_SINGING_QUESTION_NAME_MAX_LENGTH} /></label>
        <label>{t('sight.uploadSource')}<input type="file" name="file" accept={attachmentAccept('musicxml')} required /></label>
        <p>{t('sight.publicScope')}</p>
        <button className="primary-button" disabled={busy}>{t('sight.publishPublic')}</button>
      </form>
      {selected?.editToken && <button className="secondary-button" disabled={busy} onClick={() => setConfirming(true)}>{t('sight.deleteQuestion')} · {selected.title}</button>}
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
