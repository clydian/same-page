import { useEffect, useState } from 'react';
import { useMessages } from '../../i18n';
import { publicQuestionsSchema, readOnlyQuestion, type PublishedQuestion } from '../../shared/sight-singing';
import { useApplicationIdentity } from '../auth/application-identity';
import { FloatingAddButton } from '../components/floating-add-button';
import { TaskHeader } from '../components/task-header';
import { useNetworkStatus } from '../platform/use-network-status';
import { driveCacheOwnerKey } from '../score-library/drive-library-cache';
import { useDriveLibraryResource } from '../score-library/use-drive-library';
import { useReadResource } from '../settings/use-read-resource';
import { createPracticeCue } from './challenge-audio';
import { publicExercises } from './public-exercises';
import { pieceRenamer, publicPath, readSightSinging } from './read';
import { QuestionList, QuestionWorkspace } from './sight-singing-page';
import { useChallengeMix } from './use-challenge-mix';

const publicId = 'public-exercises';

export default function PublicPractice() {
  const { authenticatedUserId, authenticatedSessionId } = useApplicationIdentity();
  return <PublicLibrary key={authenticatedSessionId} userId={authenticatedUserId ?? publicId} sessionId={authenticatedSessionId ?? ''} />;
}

function PublicLibrary({ userId, sessionId }: { userId: string; sessionId: string }) {
  const t = useMessages('practice');
  const entry = useMessages('entry');
  const online = useNetworkStatus();
  const published = useReadResource({ owner: driveCacheOwnerKey(userId, publicId), driveId: publicId,
    kind: 'sight-singing', variant: 'public-questions' }, signal =>
    readSightSinging(publicPath, publicQuestionsSchema, signal, sessionId ? { 'x-same-page-owner-user-id': userId } : undefined), undefined, 1000, online);
  const refresh = () => { if (online) void published.refresh().catch(() => undefined); };
  const choirId = published.data?.choirId ?? publicId;
  const owner = driveCacheOwnerKey(userId, choirId);
  const authorized = Boolean(sessionId && published.data?.choirId);
  const { snapshot: { access } } = useDriveLibraryResource(owner, choirId, authorized, authorized, sessionId);
  const canPublishOfficial = authorized && online;
  const scope = { userId, choirId, sessionId };
  const [selection, select] = useState<{ question?: PublishedQuestion } | null>(null);
  const [recentPiece, remember] = useState('basics');
  const [practiceCue] = useState(createPracticeCue);
  const audioMix = useChallengeMix(publicId);
  const [pitchTraceEnabled, setPitchTraceEnabled] = useState(false);
  const [showSolfege, setShowSolfege] = useState(false);
  useEffect(() => {
    const hide = () => { if (document.hidden) practiceCue.cancel(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); practiceCue.cancel(); };
  }, [practiceCue, selection]);
  const catalog = published.data?.questions ?? [];
  const basics = publicExercises.map(({ id, title, bars }) => readOnlyQuestion({
    id, title: entry(`home.${title}`), first: 0, last: bars.length - 1, version: 1,
    piece: { id: 'basics', name: t('sight.basics') }, singing: { restricted: false, parts: [{ track: 0, name: t('sight.part', { number: 1 }), voices: [] }] },
  }));
  const back = () => { select(null); refresh(); };
  if (selection && (selection.question || authorized)) return <QuestionWorkspace publicPractice
    {...scope} {...{ owner, canPublishOfficial, practiceCue, catalog, pitchTraceEnabled, setPitchTraceEnabled, showSolfege, setShowSolfege, audioMix }}
    driveName={access.kind === 'opened' ? access.choir.name : t('sightPractice')}
    scores={access.kind === 'opened' ? access.result.scores : []} exerciseType="sight-singing"
    canReadCloud={online} retryConnection={refresh} question={selection.question} onBack={back}
    onResult={async () => undefined} resultNotice={null} onCopySaved={() => {}} onMemberDenied={back}
    revalidateAccess={refresh} onQuestionChange={async (_, question) => {
      if (!question) return back();
      remember(question.piece?.id ?? '');
      select({ question });
      refresh();
    }} />;
  return <div className="app-page challenge-library">
    <TaskHeader title={t('sightPractice')} subtitle={entry('home.publicLocal')} backTo="/" />
    <main className="page-shell settings-page challenge-page">
      <section className="challenge-library-section" aria-label={t('sight.publishedQuestions')}>
        {online && Boolean(published.error) && <p role="status">{t('sight.publishedError')}{' '}
          <button type="button" className="text-button" onClick={refresh}>{t('sight.retryLoad')}</button></p>}
        <QuestionList questions={online ? [...basics, ...catalog] : basics} rhythm={false} recentPiece={recentPiece}
          rename={canPublishOfficial ? pieceRenamer({ choirId, userId, exerciseType: 'sight-singing' }, refresh, true) : undefined}
          leaderboard={null} reads={{ owner, choirId, canReadCloud: online, scope }} open={question => {
            practiceCue.prepare();
            remember(question.piece?.id ?? '');
            select({ question });
          }} />
      </section>
    </main>
    {canPublishOfficial && <FloatingAddButton label={t('sight.create')} onPress={() => select({})} />}
  </div>;
}
