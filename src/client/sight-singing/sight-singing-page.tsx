import { FeedbackMessage } from "../components/feedback-message";
import { useFeedbackMessage } from "../components/use-feedback-message";
import { useLiveQuery } from 'dexie-react-hooks';
import { ChevronDown, ChevronRight, MoreHorizontal, Pencil, Settings, Share2, SlidersHorizontal, Trash2, Trophy, UsersRound } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLongPress } from 'react-aria';
import { Button, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useAppLocale, useMessages } from '../../i18n';
import { attachmentAccept, attachmentFormat, attachmentNameSchema } from '../../shared/attachments';
import { scoreDisplayName } from '../../shared/score-display-name';
import type { ScoreSummary } from '../../shared/scores';
import { pieceGroups, questionPiece, publishedQuestionResponseSchema, publishedQuestionsSchema,
  SIGHT_SINGING_QUESTION_NAME_MAX_LENGTH, SIGHT_SINGING_SCORE_MAX_BYTES,
  type PracticeQuestionType, type PublishedQuestion, type QuestionBeats, type QuestionPublication } from '../../shared/sight-singing';
import { diagnosticFetch, parseDiagnosticResponse } from '../diagnostics/diagnostics';
import { presentationSessionId, useApplicationIdentity, type ApplicationIdentity } from '../auth/application-identity';
import { readAvailableOfflineSession } from '../auth/offline-session';
import { detectInstallGuide, isWeChat } from '../install/install-context';
import CopyInstallLink from '../install/copy-install-link';
import { isPracticePath, practicePath } from './question-link';
import { loginHref } from '../auth/login-return';
import { FloatingAddButton } from '../components/floating-add-button';
import { LoadingStatus, PendingText } from '../components/loading-status';
import { TaskHeader } from '../components/task-header';
import { useNetworkStatus } from '../platform/use-network-status';
import { useLibraryAttachments } from '../score-library/attachments/use-library-attachments';
import { driveCacheOwnerKey, type DriveCacheOwnerKey } from '../score-library/drive-library-cache';
import { useDriveLibraryResource } from '../score-library/use-drive-library';
import { PracticePanel } from './practice-panel';
import { useExitLayer } from '../navigation/navigation-context';
import { Menu } from '../navigation/overlays';
import { captureNavigationIdentity, type DriveReadIdentity } from '../settings/navigation-events';
import { invalidateReadResources } from '../settings/read-resource';
import { useReadResource } from '../settings/use-read-resource';
import { captureSettingsLifetime, useSettingsLifetime } from '../settings/use-settings-lifetime';
import { ConfirmDialog } from '../settings/confirm-dialog';
import { ChallengePracticeSettings, SingingReviewVolumes } from './challenge-practice-settings';
import { createPracticeCue } from './challenge-audio';
import { ChallengeRun } from './challenge-run';
import { useSingingBacking } from './use-singing-backing';
import { useSightSingingScoreFormat } from './format-score';
import { RhythmRun, type RhythmOption } from '../rhythm-practice/rhythm-run';
import type { RhythmReviewMix } from '../rhythm-practice/replay';
import { PracticeVolume } from '../playback/practice-setting';
import { RhythmLatencySetting } from '../rhythm-practice/latency-setting';
import { useRhythmLatency } from '../rhythm-practice/latency';
import type { PracticeBoard, PracticeBoardAttempt } from '../playback/practice-result';
import { buildRhythmTimeline } from '../rhythm-practice/timeline';
import { buildMelody, type MelodyVoice } from './melody';
import { groupSingingParts, preferredPracticePart, selectSingingPart } from './singing-part';
import { PartRow, PieceCatalog, QuestionSummary, type SummaryAccess } from './piece-catalog';
import { SettingsRequestError } from '../settings/settings-request';
import { QuestionRangeEditor } from './question-range-editor';
import { ScoreBadges } from './score-badge';
import { nearbyPracticeRanks, rankScores } from './practice-ranking';
import { RankBadge } from './practice-standing';
import { sightSingingAccess } from './access';
import { pendingForQuestion, removePendingResult, retryPracticeResult, submitPracticeResult, pendingResultEvent } from './pending-results';
import { leaderboardVariant, revalidatePracticeResults, readPracticeLeaderboard, readRhythmResults, readSightSingingResults, withdrawSightSingingResult,
  type PracticeResultSaveStatus, type SightSingingResultFilters } from './result-publication';
import type { RhythmBadge, RhythmResultSubmission } from '../../shared/rhythm-results';
import { sightSingingSpeeds, type PublishedSightSingingResult, type PracticeLeaderboard, type SightSingingResultSubmission } from '../../shared/sight-singing-results';
import { isSettingsReadDenied } from '../settings/settings-request';
import { capturePublishedCatalog, forgetPublishedQuestionAccess, readPublishedQuestionCopies, recordPublishedQuestionChange } from './published-question-cache';
import { isSightSingingMemberDenied, pieceRenamer, publishedPath, readSightSinging } from './read';
import { useChallengeMix } from './use-challenge-mix';
import { useMelodySource, type MelodySource } from './use-melody-source';
import './sight-singing.css';
import './sight-singing-workspace.css';

export default function SightSingingPage({ exerciseType = 'sight-singing' }: { exerciseType?: PracticeQuestionType }) {
  const { choirId = '' } = useParams();
  const identity = useApplicationIdentity();
  const owner = driveCacheOwnerKey(identity.localUserId, choirId);
  return <SightSingingAccess key={JSON.stringify([owner, choirId, exerciseType])} owner={owner} choirId={choirId} identity={identity} exerciseType={exerciseType} />;
}

function SightSingingAccess({ owner, choirId, identity, exerciseType }: {
  owner: DriveCacheOwnerKey; choirId: string; identity: ApplicationIdentity; exerciseType: PracticeQuestionType;
}) {
  const online = useNetworkStatus();
  const [previousSession, setPreviousSession] = useState(identity.authenticatedSessionId);
  const userId = identity.localUserId;
  const remembered = useLiveQuery(() => userId ? readAvailableOfflineSession(userId).catch(() => null) : null, [userId]);
  const presentation = presentationSessionId(identity, previousSession);
  if (previousSession !== presentation) setPreviousSession(presentation);
  const sessionId = presentation ?? (identity.onlineState === 'checking' || identity.onlineState === 'unreachable' ? remembered?.sessionId : null);
  const authenticated = Boolean(identity.authenticatedSessionId);
  const { library, snapshot: { access, reading, refreshMessage } } =
    useDriveLibraryResource(owner, choirId, authenticated, Boolean(sessionId), sessionId);
  const { member, signedOut, driveDenied } = sightSingingAccess(access, reading.authority, identity);
  const denied = signedOut || driveDenied;
  useEffect(() => {
    if (!denied || !userId || !sessionId) return;
    const signal = new AbortController().signal;
    void forgetPublishedQuestionAccess({ userId, choirId, sessionId }, signal).catch(() => undefined);
  }, [choirId, denied, sessionId, userId]);
  const [admittedSession, setAdmittedSession] = useState<string | null>(null);
  const rememberedMember = sessionId === remembered?.sessionId && access.kind === 'opened'
    && access.local && access.rememberedMembership && !access.choir.isPreviewEntry;
  const nextAdmission = denied || !sessionId ? null : member || rememberedMember || admittedSession === sessionId ? sessionId : null;
  if (admittedSession !== nextAdmission) setAdmittedSession(nextAdmission);
  const retryConnection = () => {
    if (!navigator.onLine) return;
    void (authenticated ? library.refresh() : identity.session.refetch()).catch(() => undefined);
  };
  const checking = online && (identity.onlineState === 'checking' || authenticated && reading.request === 'pending' && !refreshMessage);
  if (nextAdmission && userId && access.kind === 'opened') return <QuestionLibrary key={nextAdmission} checking={checking}
    owner={owner} choirId={choirId} userId={userId} sessionId={nextAdmission} exerciseType={exerciseType} driveName={access.choir.name}
    canReadCloud={online && member} retryConnection={retryConnection} sessionExpiresAt={remembered?.expiresAt}
    canPublishOfficial={access.result.permissions.rehearsal?.canManageExercises ?? false}
    scores={access.result.scores} />;

  const restoring = identity.restoring || (userId !== null && remembered === undefined) || access.kind === 'loading';
  return <ChallengeEntry choirId={choirId} exerciseType={exerciseType} denied={driveDenied} signedOut={signedOut && (online || reading.authority === 'signed-out')}
    loading={!denied && (restoring || checking)}
    retry={retryConnection} />;
}

function ChallengeEntry({ choirId, exerciseType, denied, signedOut = false, loading = false, retry }: {
  choirId: string; exerciseType: PracticeQuestionType; denied: boolean; signedOut?: boolean; loading?: boolean; retry: () => void;
}) {
  const t = useMessages('practice');
  const entry = useMessages('entry');
  const online = useNetworkStatus();
  const [params] = useSearchParams();
  const target = practicePath(choirId, exerciseType, params.get('question'));
  const embedded = detectInstallGuide(navigator.userAgent, navigator.maxTouchPoints).endsWith('external');
  const practice = t(exerciseType === 'rhythm' ? 'rhythmPractice' : 'sightPractice');
  return <div className="app-page">
    <TaskHeader title={practice} backTo={`/choirs/${choirId}/tools`} />
    <main className="page-shell settings-page challenge-page">
      {loading ? <LoadingStatus>{t('sight.loading')}</LoadingStatus>
        : signedOut && embedded && isPracticePath(target) ? <div className="practice-entry-options">
          <section>
            <h2>{t('practiceInApp')}</h2>
            <p>{t('openInApp')}</p>
            <CopyInstallLink key={target} addressOnFailure label={t('copyQuestionLink')} copied={t('sight.linkCopied')}
              url={new URL('/app' + target, window.location.origin).href} />
          </section>
          <section>
            <h2>{t(isWeChat(navigator.userAgent) ? 'practiceInWeChat' : 'practiceHere')}</h2>
            <p>{t('practiceMemberLogin')}</p>
            <Link className="primary-button" to={loginHref(target)}>{t('loginAndPractice')}</Link>
          </section>
        </div>
        : signedOut ? <p><Link className="primary-button" to={loginHref(target)}>{entry('drive.login')}</Link></p>
        : denied ? <p role="status"><span>{t('sight.needMember', { practice })}</span>{' '}<Link to="/drives?join=1" state={isPracticePath(target) ? { practiceReturn: target } : undefined}>{entry('drive.join')}</Link></p>
          : <p role="status">{t(online ? 'sight.publishedError' : 'sight.connectToLoad')}{online && <>{' '}
            <button type="button" className="text-button" onClick={retry}>{entry('identity.retryConnection')}</button></>}</p>}
    </main>
  </div>;
}

type DriveContext = { exerciseType: PracticeQuestionType; owner: DriveCacheOwnerKey; choirId: string; sessionId: string; userId: string; canPublishOfficial: boolean; scores: ScoreSummary[]; canReadCloud: boolean; sessionExpiresAt?: number; retryConnection: () => void };
type ChallengeReads = Pick<DriveContext, 'owner' | 'choirId' | 'canReadCloud'> & { onMemberDenied?: () => void };
type PracticeRankRow = PracticeLeaderboard['results'][number];
type RankSummary = PracticeLeaderboard['participants'][number];
type PublishedPracticeRow = PublishedSightSingingResult & { rhythmBadge?: RhythmBadge };
const resultVariant = (rhythm: boolean, filters: SightSingingResultFilters) =>
  (rhythm ? 'rhythm:' : '') + JSON.stringify(filters);

function useChallengeRead<T>({ owner, choirId, canReadCloud, onMemberDenied }: ChallengeReads, key: Pick<DriveReadIdentity, 'subjectId' | 'variant'>,
  load: (signal: AbortSignal) => Promise<T>, enabled = true) {
  return useReadResource<T>({ owner, driveId: choirId, kind: 'sight-singing', ...key }, async signal => {
    try { return await load(signal); }
    catch (error) {
      if (!signal.aborted && isSightSingingMemberDenied(error)) onMemberDenied?.();
      throw error;
    }
  }, undefined, 0, canReadCloud && enabled);
}

type SourceMode = 'saved' | 'library' | 'upload';
const versionTag = (version: number) => `V${version}`;

function publisherLabel(publisher: PublishedQuestion['publisher'], t: ReturnType<typeof useMessages<'practice'>>) {
  if (publisher.kind !== 'member') return t('sight.officialPublisher');
  if (publisher.own) return t('sight.selfPublisher');
  return publisher.name ? t('sight.namedPublisher', { name: publisher.name }) : t('sight.memberPublisher');
}

function QuestionLibrary({ driveName, checking, ...props }: DriveContext & { driveName: string; checking: boolean }) {
  const t = useMessages('practice');
  const libraryMessages = useMessages('library');
  const online = useNetworkStatus();
  const { exerciseType } = props;
  const rhythm = exerciseType === 'rhythm';
  const questionsVariant = rhythm ? 'rhythm-questions' : 'questions';
  const scope = { userId: props.userId, choirId: props.choirId, sessionId: props.sessionId };
  const [localRevision, refreshLocal] = useState(0);
  const local = useLiveQuery(() => readPublishedQuestionCopies(scope, exerciseType).catch(() => null),
    [exerciseType, scope.userId, scope.choirId, scope.sessionId, localRevision]);
  const [expired, setExpired] = useState(false);
  const expiresAt = local?.expiresAt ?? props.sessionExpiresAt;
  useEffect(() => {
    if (!expiresAt) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const remaining = expiresAt - Date.now();
      setExpired(remaining <= 0);
      if (remaining > 0) timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
    };
    check();
    window.addEventListener('focus', check);
    return () => { clearTimeout(timer); window.removeEventListener('focus', check); };
  }, [expiresAt]);
  const copies = expired ? undefined : local?.copies;
  // The stored copy was committed after auditing the installed player assets.
  // A cold open independently rechecks the current shell before using it.
  const available = navigator.serviceWorker?.controller ? copies : undefined;
  const published = useChallengeRead(props, { variant: questionsVariant }, async signal => {
    const remember = await capturePublishedCatalog(scope, exerciseType, signal).catch(() => null);
    try {
      const data = await readSightSinging(publishedPath(scope.choirId, exerciseType), publishedQuestionsSchema, signal, { 'x-same-page-owner-user-id': scope.userId });
      await remember?.(data.questions).catch(() => undefined);
      return data;
    } catch (error) {
      if (isSightSingingMemberDenied(error)) await forgetPublishedQuestionAccess(scope, signal).catch(() => undefined);
      else if (isSettingsReadDenied(error)) await remember?.([]).catch(() => undefined);
      throw error;
    }
  });
  const denied = published.authority === 'signed-out' || published.authority === 'revoked';
  const memberDenied = () => {
    published.clear();
    const signal = new AbortController().signal;
    void forgetPublishedQuestionAccess(scope, signal).catch(() => undefined);
  };
  const reads = { ...props, onMemberDenied: memberDenied };
  const board = useChallengeRead<PracticeLeaderboard>(reads, { variant: leaderboardVariant(props.exerciseType) }, signal =>
    readPracticeLeaderboard(props.choirId, props.userId, exerciseType, signal), !denied);
  const [params, setParams] = useSearchParams();
  const linkedId = params.get('question');
  const [localSelection, setSelection] = useState<{ question?: PublishedQuestion; fromCache?: boolean } | null>(null);
  const catalog = published.data?.questions;
  // Resolve only from this member's catalog. A confirmed catalog supersedes saved copies.
  const linked = linkedId !== null && (catalog ?? available?.map(copy => copy.question))?.find(item => item.id === linkedId);
  const selection = useMemo(() => linkedId === null ? localSelection : linked ? { question: linked, fromCache: !catalog } : null,
    [linkedId, localSelection, linked, catalog]);
  const recentKey = 'same-page:practice-piece:' + JSON.stringify([props.userId, props.choirId, exerciseType]);
  const [recentPiece, setRecentPiece] = useState(() => {
    try { return localStorage.getItem(recentKey); } catch { return null; }
  });
  const rememberPiece = (question: PublishedQuestion) => {
    const id = questionPiece(question)?.id ?? '';
    setRecentPiece(id);
    try { localStorage.setItem(recentKey, id); } catch { /* Keep the in-memory choice. */ }
  };
  const [practiceCue] = useState(createPracticeCue);
  useEffect(() => {
    if (!selection) return;
    const hide = () => { if (document.hidden) practiceCue.cancel(); };
    document.addEventListener('visibilitychange', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      practiceCue.cancel();
    };
  }, [selection, practiceCue]);
  const [pitchTraceEnabled, setPitchTraceEnabled] = useState(false);
  const [showSolfege, setShowSolfege] = useState(false);
  const mix = useChallengeMix(props.userId);
  // Keep the write alive across a return to the question library, but not
  // across a change of identity or loss of drive access.
  const resultLifetimes = useRef(new Set<AbortController>());
  const resultFeedback = useFeedbackMessage();
  const canPublishResult = props.canReadCloud && !denied;
  useEffect(() => {
    const pending = resultLifetimes.current;
    return () => { for (const controller of pending) controller.abort(); };
  }, [canPublishResult, props.choirId, props.userId]);
  const recordResult = async (questionId: string, attempt: SightSingingResultSubmission | RhythmResultSubmission): Promise<PracticeResultSaveStatus | undefined> => {
    const report = (status: PracticeResultSaveStatus) => {
      if (!rhythm && status !== 'saved') resultFeedback.setMessage(status === 'failed' ? t('sight.resultSave.failed')
        : libraryMessages('settingsMutationOperationResultNotConfirmed'), { duration: 8000 });
      return status;
    };
    if (denied) return report('failed');
    resultFeedback.dismiss();
    const controller = new AbortController(), current = captureNavigationIdentity();
    resultLifetimes.current.add(controller);
    try {
      const status = await submitPracticeResult(props.userId, props.choirId, questionId, attempt, canPublishResult, controller.signal);
      if (!current()) return;
      if (status === 'pending') {
        resultFeedback.setMessage(t('resultSheet.pending'), { duration: 6000 });
        return status;
      }
      return report(status);
    } catch (error) {
      if (controller.signal.aborted || !current()) return;
      if (isSightSingingMemberDenied(error)) memberDenied();
      else if (!rhythm && error instanceof SettingsRequestError && error.status === 409) {
        refresh();
        resultFeedback.setMessage(t('sight.changed'), { duration: 8000 });
        return 'failed';
      } else return report('failed');
    } finally {
      resultLifetimes.current.delete(controller);
    }
  };
  const resultNotice = <FeedbackMessage feedback={resultFeedback} />;
  const refresh = () => {
    if (!props.canReadCloud) { props.retryConnection(); return; }
    void published.refresh().catch(() => undefined);
    if (!denied) void board.refresh().catch(() => undefined);
  };
  const { refresh: refreshQuestions } = published;
  const { refresh: refreshBoard } = board;
  useEffect(() => {
    if (!props.canReadCloud) return;
    const verify = () => {
      if (document.visibilityState !== 'visible') return;
      void refreshQuestions().catch(() => undefined);
      if (!denied) void refreshBoard().catch(() => undefined);
    };
    window.addEventListener('focus', verify);
    document.addEventListener('visibilitychange', verify);
    return () => {
      window.removeEventListener('focus', verify);
      document.removeEventListener('visibilitychange', verify);
    };
  }, [props.canReadCloud, denied, refreshQuestions, refreshBoard]);
  if (denied) {
    if (localSelection) setSelection(null);
    return <ChallengeEntry choirId={props.choirId} exerciseType={props.exerciseType} denied signedOut={published.authority === 'signed-out'} retry={refresh} />;
  }
  if (expired && !props.canReadCloud) return <ChallengeEntry choirId={props.choirId} exerciseType={props.exerciseType} denied={false} loading={checking} retry={refresh} />;
  // Local copies may finish loading before the session or drive has been checked.
  const awaitingQuestions = local === undefined || (props.canReadCloud ? !published.error : checking);
  if (linkedId !== null && !linked) {
    const pending = !catalog && awaitingQuestions;
    return <div className="app-page">
      <TaskHeader title={t(rhythm ? 'rhythmPractice' : 'sightPractice')} backTo={practicePath(props.choirId, exerciseType)}
        backBehavior="parent" backLabel={t('sight.backToQuestions')} />
      <main className="page-shell settings-page challenge-page">
        {pending ? <LoadingStatus>{t('sight.loading')}</LoadingStatus>
          : <p role="status">{t(catalog ? 'sight.questionMissing' : online ? 'sight.publishedError' : 'sight.connectToLoad')}{' '}
            {online && <button type="button" className="text-button" onClick={refresh}>{t('sight.retryLoad')}</button>}</p>}
      </main>
    </div>;
  }
  const selectedQuestion = selection?.question && catalog?.find(question => question.id === selection.question?.id);
  const removed = selection?.question && ((catalog && selectedQuestion?.version !== selection.question.version)
    || (selection.fromCache && local !== undefined && !copies?.some(copy => copy.question.id === selection.question?.id
      && copy.question.version === selection.question.version) && (!props.canReadCloud || !selectedQuestion)));
  if (removed) setSelection(null);
  const activeQuestion = selectedQuestion ?? selection?.question;
  if (selection && !removed) return <QuestionWorkspace key={linked ? `${linked.id}:${linked.version}` : undefined} {...reads} practiceCue={practiceCue} driveName={driveName}
    catalog={catalog ?? []} question={activeQuestion} pitchTraceEnabled={pitchTraceEnabled} setPitchTraceEnabled={setPitchTraceEnabled}
    showSolfege={showSolfege} setShowSolfege={setShowSolfege}
    audioMix={mix} canEditQuestion={selectedQuestion?.canEdit}
    offlineReady={available?.some(({ question }) => question.id === activeQuestion?.id && question.version === activeQuestion.version)}
    onResult={recordResult} resultNotice={resultNotice}
    onCopySaved={() => refreshLocal(revision => revision + 1)}
    revalidateAccess={refresh} onQuestionChange={async (id, question, signal) => {
      await recordPublishedQuestionChange(scope, exerciseType, id, question, signal).catch(() => undefined);
      if (signal.aborted) return;
      if (catalog) published.update({ questions: [...catalog.filter(item => item.id !== id), ...(question ? [question] : [])] });
      if (!question && selection.question?.id === id) setSelection(null);
      if (question && (selection.question?.id !== question.id || selection.question.version !== question.version)) {
        rememberPiece(question);
        if (!linked) setSelection({ question });
      }
      invalidateReadResources(key => key.owner === props.owner && key.driveId === props.choirId && key.variant === questionsVariant);
      refresh();
    }} onBack={() => {
      if (linked) { rememberPiece(linked); setParams({}, { replace: true }); }
      setSelection(null);
      refresh();
    }} />;
  const cachedQuestions = available?.map(copy => copy.question).sort((a, b) => a.title.localeCompare(b.title));
  const shown = online && catalog ? catalog : cachedQuestions?.length ? cachedQuestions : undefined;
  const listPending = !shown && awaitingQuestions;
  const boardPending = props.canReadCloud && !board.data && !board.error;
  const readMessage = !shown && !listPending ? t(online ? 'sight.publishedError' : 'sight.connectToLoad')
    : props.canReadCloud && catalog?.length && !board.data && board.error ? t('sight.publishedResultsError') : null;
  return <div className="app-page challenge-library">
    <TaskHeader title={t(rhythm ? 'rhythmPractice' : 'sightPractice')}
      backTo={`/choirs/${props.choirId}/tools`} />
    <main className="page-shell settings-page challenge-page">
      {resultNotice}
      <section className="challenge-library-section" aria-label={t('sight.publishedQuestions')}>
        {readMessage && <p role="status">{readMessage}{online && <>{' '}
          <button type="button" className="text-button" onClick={refresh}>{t('sight.retryLoad')}</button></>}</p>}
        {listPending && <LoadingStatus>{t('sight.loading')}</LoadingStatus>}
        {shown && (shown.length > 0 || online && catalog) && <QuestionList questions={shown} rhythm={rhythm} recentPiece={recentPiece}
          rename={props.canPublishOfficial && props.canReadCloud && catalog ? pieceRenamer(props, refresh) : undefined}
          leaderboard={props.canReadCloud ? board.data ?? (boardPending ? undefined : null) : null}
          reads={{ ...reads, scope }} open={(question) => {
            practiceCue.prepare();
            rememberPiece(question);
            setSelection({ question, fromCache: !catalog || !online });
          }} />}
      </section>
    </main>
    {props.canReadCloud && <FloatingAddButton label={t('sight.create')} onPress={() => setSelection({})} />}
  </div>;
}

export function QuestionList({ rename, questions, leaderboard, reads, open, rhythm, recentPiece }: {
  recentPiece: string | null;
  rename?: (anchor: PublishedQuestion, name: string) => Promise<boolean>; questions: PublishedQuestion[]; leaderboard?: PracticeLeaderboard | null; reads: ChallengeReads & SummaryAccess;
  open: (question: PublishedQuestion) => void; rhythm: boolean;
}) {
  const t = useMessages('practice');
  const byQuestion = new Map<string, PracticeRankRow[]>();
  for (const score of leaderboard?.results ?? []) {
    const top = byQuestion.get(score.questionId) ?? [];
    top.push(score);
    byQuestion.set(score.questionId, top);
  }
  const summaries = leaderboard && new Map(leaderboard.participants.map(item => [item.questionId, item]));
  const render = (items: PublishedQuestion[]) => <ul className="challenge-card-grid" role="list" aria-busy={leaderboard === undefined}>
    {items.map(question => <QuestionCard key={question.id} question={question} top={byQuestion.get(question.id)}
      reads={reads} summary={summaries?.get(question.id)}
      rhythm={rhythm}
      ready={Boolean(leaderboard)} open={open} />)}
  </ul>;
  if (!questions.length) return <p className="challenge-empty">{t('sight.noPublished')}</p>;
  return <PieceCatalog rename={rename} key={JSON.stringify(reads.scope)} questions={questions}
    recentPiece={recentPiece} render={render} />;
}

function QuestionCard({ question, top, summary, reads, ready, open, rhythm }: {
  question: PublishedQuestion; top?: PracticeRankRow[]; summary?: RankSummary; ready: boolean;
  open: (question: PublishedQuestion) => void;
  reads: ChallengeReads & SummaryAccess; rhythm: boolean;
}) {
  const t = useMessages('practice');
  const rankingId = useId();
  const [expanded, setExpanded] = useState(false);
  const rows = top;
  const participants = summary?.count ?? (ready ? 0 : undefined);
  const label = t(expanded || summary?.personal ? 'sight.bestResults' : 'sight.topThree');
  const showDetailsButton = Boolean(rows?.length) || expanded;
  const enter = () => open(question);
  return <li className="challenge-card" onClick={event => {
    if (event.target instanceof Element && !event.target.closest('button, a')) enter();
  }}>
    <button type="button" className="challenge-card-open" onClick={enter}>
      <span><strong>{question.title}</strong>
        <QuestionSummary question={question} access={reads} />
        <small className={question.publisher.kind === 'member' && question.publisher.own
          ? 'visually-hidden' : undefined}>{publisherLabel(question.publisher, t)}</small></span>
      <span className="singing-practice-link">
        <span className="visually-hidden">{t('practice')}</span>
        <ChevronRight size={16} aria-hidden="true" />
      </span>
    </button>
    {(showDetailsButton || Boolean(participants)) && <div className="challenge-card-podium">
      {(participants !== undefined || showDetailsButton) && <div className="challenge-card-summary">
        {showDetailsButton && <span>{label}</span>}
        {participants !== undefined && <span className="challenge-card-participants"><UsersRound size={14} aria-hidden="true" />
          {t('sight.participants', { count: participants })}</span>}
        {showDetailsButton && <button type="button" className="challenge-card-detail-button" aria-label={t('sight.rankDetails')}
          aria-controls={rankingId} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <ChevronDown size={17} aria-hidden="true" />
        </button>}
      </div>}
      <div id={rankingId}>
        {expanded && showDetailsButton ? <ExpandedQuestionRanks reads={reads} question={question} rhythm={rhythm} userId={reads.scope.userId} />
          : <QuestionRanks rows={rows} ready={ready} label={label} personal={summary?.personal} />}
      </div>
    </div>}
  </li>;
}

function ExpandedQuestionRanks({ reads, question, rhythm, userId }: {
  reads: ChallengeReads; question: PublishedQuestion; rhythm: boolean; userId: string;
}) {
  const t = useMessages('practice');
  const details = useChallengeRead(reads, { subjectId: question.id, variant: resultVariant(rhythm, {}) }, signal =>
    (rhythm ? readRhythmResults : readSightSingingResults)(reads.choirId, question.id, userId, {}, signal));
  if (details.data) return <QuestionRanks rows={details.data.results} ready label={t('sight.bestResults')} showMetadata showVersions={question.version > 1} />;
  if (reads.canReadCloud && !details.error) return <LoadingStatus>{t('sight.loading')}</LoadingStatus>;
  return <p className="challenge-card-empty" role="status">{t('sight.publishedResultsError')}{' '}
    <button className="text-button" type="button" onClick={() => void details.refresh().catch(() => undefined)}>{t('sight.retryLoad')}</button>
  </p>;
}

function QuestionRanks({ rows, ready, label, personal, showMetadata, showVersions }: {
  rows?: PracticeRankRow[]; ready: boolean; label: string; personal?: RankSummary['personal']; showMetadata?: boolean; showVersions?: boolean;
}) {
  const t = useMessages('practice');
  const library = useMessages('library');
  const formatScore = useSightSingingScoreFormat();
  if (!rows?.length) return <p className="challenge-card-empty">{ready ? t('sight.noCardScores') : '—'}</p>;
  const ranked = rankScores(rows);
  // The collapsed list omits intervening singers. Only the server knows the viewer's place.
  const extra = personal && personal.place > 3 ? [{ row: personal, place: personal.place, tied: personal.tied }] : [];
  return <ol className="challenge-card-ranks" role="list" aria-label={label}>
    {[...ranked, ...extra].map(({ row, place, tied }, index) => {
      const result = 'displayName' in row ? row : undefined;
      const own = result ? result.own : true;
      return <li key={`${index}:${row.id}`} data-own={own || undefined}>
        <RankBadge place={place} tied={tied} />
        <div className="challenge-card-result">
          <div className="challenge-card-result-main"><span>{own ? library('membershipManagement') : result?.displayName}</span>
            <strong className="challenge-marked-score">
              <ScoreBadges badge={row.badge} perfect={row.perfect} writtenOctave={row.writtenOctave} rhythmBadge={row.rhythmBadge} />
              {t('sight.takeScore', { score: formatScore(row.score) })}
            </strong>
          </div>
          {showMetadata && result && <small>{result.voiceName}{showVersions && ` · ${versionTag(result.version)}`}
            {` · ${result.speed.toFixed(2)}×`}</small>}
        </div>
      </li>;
    })}
  </ol>;
}

function PublishedResultRow({ row, place, tied, showVersions, showVoice, showSpeed, compact, personalBest, canRemove, onRemove }: {
  row: PublishedPracticeRow; place: number; tied: boolean; showVersions: boolean; showVoice: boolean; showSpeed: boolean;
  compact: boolean; personalBest: boolean; canRemove: boolean; onRemove: () => void;
}) {
  const t = useMessages('practice');
  const library = useMessages('library');
  const formatScore = useSightSingingScoreFormat();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openMenu = () => {
    trigger.current?.focus({ preventScroll: true });
    setOpen(true);
  };
  const { longPressProps } = useLongPress({ isDisabled: !row.own || !canRemove, onLongPress: openMenu });
  const details = [showVoice && row.voiceName, showVersions && versionTag(row.version), showSpeed && `${row.speed.toFixed(2)}×`]
    .filter(Boolean).join(' · ');
  const actionsLabel = library('choirMoreOperations', { name: row.displayName });
  return <li data-own={row.own || undefined} onContextMenu={row.own && canRemove ? event => {
    if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target) || event.target.closest('.challenge-score-badge-button')) return;
    event.preventDefault();
    if (event.button === 2) openMenu();
  } : undefined}>
    <div className="challenge-ranked-person" {...(row.own && canRemove ? longPressProps : undefined)}>
      <RankBadge place={place} tied={tied} />
      <span><strong>{compact && row.own ? t('resultSheet.you') : row.displayName}</strong>
        {row.own && !compact && <span className="practice-own-label">{t('resultSheet.you')}</span>}
        {personalBest && <span className="practice-own-label">{t('resultSheet.personalBest')}</span>}
        {details && <small>{details}</small>}</span>
    </div>
    <strong className="challenge-marked-score">
      {!compact && <ScoreBadges badge={row.badge} perfect={row.perfect} writtenOctave={row.writtenOctave} rhythmBadge={row.rhythmBadge} />}
      {t('sight.takeScore', { score: formatScore(row.score) })}
    </strong>
    {row.own && !compact && <MenuTrigger isOpen={open && canRemove} onOpenChange={setOpen}>
      <Button ref={trigger} className="icon-button challenge-score-menu-trigger" aria-label={actionsLabel} isDisabled={!canRemove}>
        <MoreHorizontal size={18} aria-hidden="true" />
      </Button>
      <Popover className="file-menu-popover challenge-score-menu" placement="bottom end">
        <Menu aria-label={actionsLabel} autoFocus="first" onAction={onRemove}>
          <MenuItem id="withdraw" className="challenge-withdraw-item">{t('sight.withdrawAction')}</MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>}
  </li>;
}

type WaitingTake = Awaited<ReturnType<typeof pendingForQuestion>>[number];

function WaitingScore({ userId, item, online, showVersion }: {
  userId: string; item: WaitingTake; online: boolean; showVersion: boolean;
}) {
  const t = useMessages('practice');
  const formatScore = useSightSingingScoreFormat();
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const { result } = item;
  async function retry() {
    setBusy(true);
    setWaiting(false);
    const saved = await retryPracticeResult(userId, item).catch(() => false);
    setWaiting(!saved);
    setBusy(false);
  }
  return <li>
    <div><strong>{t('sight.takeScore', { score: formatScore(result.score) })}</strong>
      <small>{result.voiceName} · {result.speed.toFixed(2)}×{showVersion && ` · ${versionTag(result.version)}`}</small></div>
    {online ? <button type="button" className="text-button" disabled={busy} onClick={() => void retry()}>
      {busy ? t('resultSheet.sending') : t('retry')}</button> : <span>{t('resultSheet.waiting')}</span>}
    {online && waiting && <small role="status">{t('resultSheet.unconfirmed')}</small>}
  </li>;
}

function PublishedResults({ hasWaiting, reads, questionId, version, userId, rhythm, voiceId, completion, voices, attempt }: {
  hasWaiting: boolean; reads: ChallengeReads; questionId: string; version: number; userId: string; rhythm: boolean;
  voiceId: string; completion: boolean; voices: { id: string; label: string }[]; attempt?: PracticeBoardAttempt;
}) {
  const { choirId, canReadCloud } = reads;
  const t = useMessages('practice');
  const showVersions = version > 1;
  const [edition, setEdition] = useState<number | undefined>(completion ? version : undefined);
  const [selectedVoice, setSelectedVoice] = useState(completion ? voiceId : '');
  const [rate, setRate] = useState<SightSingingResultFilters['speed']>();
  const voice = voices.find(item => item.id === selectedVoice);
  const historicalVoice = selectedVoice.startsWith('name:') ? selectedVoice.slice(5) : undefined;
  const filters: SightSingingResultFilters = { version: edition, speed: rate,
    ...(edition ? { partId: selectedVoice || undefined } : { partName: voice?.label ?? historicalVoice }) };
  const [removing, setRemoving] = useState<PublishedPracticeRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [withdrawFailed, setWithdrawFailed] = useState(false);
  const lifetime = useSettingsLifetime();
  const variant = resultVariant(rhythm, filters);
  const results = useChallengeRead(reads, { subjectId: questionId, variant }, signal =>
    (rhythm ? readRhythmResults : readSightSingingResults)(choirId, questionId, userId, filters, signal));
  const rows = results.data?.results;
  const waitingOnly = hasWaiting && !rows?.length && !edition && !selectedVoice && !rate;
  const matchesAttempt = attempt && (!filters.version || filters.version === attempt.version)
    && (!filters.partId || filters.partId === (rhythm ? attempt.voiceId : attempt.voiceId.split(':', 1)[0]))
    && (!filters.partName || filters.partName === attempt.voiceName)
    && (rate === undefined || rate === attempt.speed);
  // Keep the read-only preview while the save refreshes an already confirmed board.
  const refreshing = results.canRead && results.authority === 'confirmed' && results.request === 'pending'
    && matchesAttempt && (attempt.status === 'saving' || attempt.status === 'saved');
  const projected: PublishedPracticeRow | undefined = completion && matchesAttempt && (
    attempt.status === 'preview' || attempt.status === 'saving' || refreshing)
    ? { id: attempt.id, version, score: attempt.score, voiceId: attempt.voiceId, voiceName: attempt.voiceName,
      speed: attempt.speed, questionId, own: true, displayName: t('resultSheet.you') }
    : undefined;
  const ranked = completion
    ? rows && (results.canMutate || refreshing) ? nearbyPracticeRanks(rows, projected) : []
    : rankScores(rows ?? []);
  const awaitingSave = matchesAttempt && attempt.status === 'saving';
  const awaitingRead = canReadCloud && !results.error && (results.request === 'pending' || !rows);
  const historicalVoices = new Set([...(results.data?.voices ?? []), ...(historicalVoice ? [historicalVoice] : [])]
    .filter(label => !voices.some(voice => voice.label === label)));
  const { refresh } = results;
  const refreshResults = () => { void refresh().catch(() => undefined); };
  const removeLabel = (edition: number) => showVersions ? t('sight.withdrawResult', { version: versionTag(edition) }) : t('sight.withdrawAction');
  const withdraw = async () => {
    if (!removing || busy || !results.canMutate) return;
    const current = captureNavigationIdentity();
    const mounted = captureSettingsLifetime(lifetime);
    setBusy(true); setWithdrawFailed(false);
    try {
      const kind = rhythm ? 'rhythm' : 'sight-singing';
      await withdrawSightSingingResult(choirId, questionId, userId, removing.id, removing.version, kind);
      // Withdrawal retains the server receipt. Retire its local retry only after success.
      await removePendingResult(userId, choirId, removing.id);
      if (mounted() && current()) revalidatePracticeResults(reads, questionId, kind);
    } catch (error) {
      if (mounted() && current()) {
        if (isSightSingingMemberDenied(error)) reads.onMemberDenied?.();
        setWithdrawFailed(true);
      }
    } finally {
      if (mounted()) setBusy(false);
    }
  };
  return <div className="challenge-published-results">
      {!completion && !waitingOnly && <div className="challenge-result-filters">
        {showVersions && <label className="challenge-version-filter">
          <span className="visually-hidden">{t('sight.resultVersionFilter')}</span>
          <select value={edition ?? ''} onChange={event => {
            setEdition(event.target.value ? version : undefined);
            if (event.target.value && historicalVoice) setSelectedVoice('');
          }}>
            <option value="">{t('sight.allVersions')}</option>
            <option value={version}>{t('sight.latestVersion')}</option>
          </select>
        </label>}
        <label className="challenge-version-filter">
          <span className="visually-hidden">{t('sight.voiceFilter')}</span>
          <select value={selectedVoice} onChange={event => setSelectedVoice(event.target.value)}>
            <option value="">{t('sight.allVoices')}</option>
            {voices.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            {edition === undefined && Array.from(historicalVoices, label => <option key={label} value={`name:${label}`}>{label}</option>)}
          </select>
        </label>
        <label className="challenge-version-filter">
          <span className="visually-hidden">{t('sight.resultSpeedFilter')}</span>
          <select value={rate ?? ''} onChange={event => setRate(sightSingingSpeeds.find(speed => String(speed) === event.target.value))}>
            <option value="">{t('sight.allSpeeds')}</option>
            {sightSingingSpeeds.map(speed => <option value={speed} key={speed}>{speed.toFixed(2)}×</option>)}
          </select>
        </label>
      </div>}
      <div className="practice-result-rank-list" data-filled={Boolean(ranked.length) || undefined} data-compact={completion || undefined}>
      {withdrawFailed && <p role="alert">{t('sight.withdrawFailed')}</p>}
      {ranked.length ? <ul className="challenge-list challenge-score-list">{ranked.map(({ row, place, tied }, index) =>
            <PublishedResultRow key={`${index}:${row.id}`} row={row} place={place} tied={tied}
              showVersions={!completion && showVersions && edition === undefined}
              showVoice={!completion && !selectedVoice}
              showSpeed={!completion && rate === undefined}
              compact={completion}
              personalBest={completion && row.own && attempt !== undefined && row.score > attempt.score}
              canRemove={!completion && results.canMutate}
              onRemove={() => { if (results.canMutate) setRemoving(row); }} />
          )}</ul>
        : awaitingRead ? <LoadingStatus>{t('sight.loading')}</LoadingStatus>
        : !rows || results.error ? <p role="status">{t('sight.publishedResultsError')} <button type="button" className="text-button" onClick={refreshResults}>{t('sight.retryLoad')}</button></p>
        : awaitingSave || completion || waitingOnly ? null : <p className="challenge-empty">{t('sight.publishedResultsEmpty')}</p>}
      </div>
      <ConfirmDialog busy={busy} onClose={() => setRemoving(null)} confirmation={removing && {
        title: removeLabel(removing.version), message: t('sight.withdrawDescription'),
        action: t('sight.withdrawAction'), destructive: true, onConfirm: withdraw,
      }} />
  </div>;
}

export function QuestionWorkspace({ publicPractice, practiceCue, driveName, catalog, exerciseType, owner, choirId, sessionId, userId, canPublishOfficial, scores, canReadCloud, retryConnection, onMemberDenied, question, onBack, canEditQuestion, revalidateAccess, onQuestionChange, offlineReady, onCopySaved,
  onResult, resultNotice, pitchTraceEnabled, setPitchTraceEnabled, showSolfege, setShowSolfege, audioMix }: DriveContext & {
  publicPractice?: boolean; practiceCue: ReturnType<typeof createPracticeCue>;
  driveName: string; catalog: PublishedQuestion[]; question?: PublishedQuestion; onBack: () => void; onMemberDenied: () => void;
  canEditQuestion?: boolean; offlineReady?: boolean; onCopySaved: () => void; revalidateAccess: () => void; onQuestionChange: (id: string, question: PublishedQuestion | null, signal: AbortSignal) => Promise<void>;
  onResult: (questionId: string, attempt: SightSingingResultSubmission | RhythmResultSubmission) => Promise<PracticeResultSaveStatus | undefined>; resultNotice: ReactNode;
  pitchTraceEnabled: boolean; setPitchTraceEnabled: (enabled: boolean) => void;
  showSolfege: boolean; setShowSolfege: (enabled: boolean) => void;
  audioMix: ReturnType<typeof useChallengeMix>;
}) {
  const t = useMessages('practice');
  const rhythm = exerciseType === 'rhythm';
  const rhythmLatency = useRhythmLatency(userId);
  const { locale } = useAppLocale();
  const online = useNetworkStatus();
  const entry = useMessages('entry');
  const libraryMessages = useMessages('library');
  const feedback = useFeedbackMessage();
  const showFailure = (key: 'validationFailure' | 'validationOffline' | 'sight.publishError' | 'sight.deleteQuestionFailed') =>
    feedback.setMessage(t(key), { duration: 8000 });
  const reportInterruptedWrite = useEffectEvent(showFailure);
  const id = useId();
  const heading = useRef<HTMLSpanElement>(null);
  const rankingButton = useRef<HTMLButtonElement>(null);
  const mixerButton = useRef<HTMLButtonElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [saved, setSaved] = useState(question);
  const [publication, setPublication] = useState<QuestionPublication>('member');
  const [sourceMode, setSourceMode] = useState<SourceMode>(question ? 'saved' : 'library');
  const [upload, setUpload] = useState<{ key: string; file: File } | null>(null);
  const [invalidUpload, setInvalidUpload] = useState(false);
  const [questionId] = useState(() => question?.id ?? crypto.randomUUID());
  const [editing, setEditing] = useState(!question);
  useEffect(() => { heading.current?.focus(); }, [editing]);
  const [titleOverride, setTitleOverride] = useState(question?.title);
  const [scoreId, setScoreId] = useState(question?.scoreId ?? '');
  const [fileChoice, setFileChoice] = useState(question?.attachmentId ? `${question.attachmentId}:${question.revision}` : '');
  const [step, setStep] = useState(0);
  const [choice, setDestination] = useState<string>();
  const [customName, setPieceName] = useState<string>();
  const currentStep = useRef<HTMLLIElement>(null);
  const previousStep = useRef(step);
  // Move focus in the step commit. A later frame could steal it from a newly focused input.
  useLayoutEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    currentStep.current?.focus({ preventScroll: true });
    currentStep.current?.closest('.app-page')?.scrollIntoView({ block: 'start' });
  }, [step]);
  const [selection, setSelection] = useState<string[]>();
  const [tags, setTags] = useState<Record<string, string>>({});
  const currentPiece = saved && questionPiece(saved);
  const groups = pieceGroups(catalog).filter(group => group.id && group.id !== currentPiece?.id);
  const preferenceKey = currentPiece?.id
    ? `same-page:${rhythm ? 'rhythm' : 'singing'}-part:${JSON.stringify([userId, choirId, currentPiece.id])}` : null;
  const preference = useMemo(() => {
    try { return preferenceKey && localStorage.getItem(preferenceKey); } catch { return null; }
  }, [preferenceKey]);
  const [voiceChoice, setVoiceChoice] = useState('');
  const [first, setFirst] = useState(question?.first ?? 0);
  const [lastChoice, setLastChoice] = useState<number | undefined>(question?.last);
  const [beats, setBeats] = useState<QuestionBeats>({ firstBeat: question?.firstBeat, lastBeat: question?.lastBeat });
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  function backFromEditor() {
    if (saving || deleting) return 'cancelled';
    if (step > 0) setStep(step - 1);
    else onBack();
    return true;
  }
  useExitLayer(editing, 'editing', destination => destination || backFromEditor());
  const [audioBusy, setAudioBusy] = useState(false);
  const [panel, setPanel] = useState<'settings' | 'scores' | 'mixer' | null>(null);
  const [rhythmActions, setRhythmActions] = useState<HTMLDivElement | null>(null);
  const [reviewTools, setReviewTools] = useState<HTMLDivElement | null>(null);
  const [rhythmMix, setRhythmMix] = useState<RhythmReviewMix>({ taps: 1, answer: 1 });
  const [measuring, setMeasuring] = useState(false);
  const saveLifetime = useRef<AbortController | null>(null);
  const deleteLifetime = useRef<AbortController | null>(null);
  // An edit can finish after the render that started it has lost cloud access.
  const cloudAvailable = useRef(false);
  useLayoutEffect(() => {
    cloudAvailable.current = canReadCloud;
    return () => { cloudAvailable.current = false; };
  }, [canReadCloud]);
  useEffect(() => () => { saveLifetime.current?.abort(); deleteLifetime.current?.abort(); }, []);
  useEffect(() => {
    if (canReadCloud) return;
    if (saveLifetime.current) {
      saveLifetime.current.abort();
      setSaving(false);
      reportInterruptedWrite('sight.publishError');
    }
    if (deleteLifetime.current) {
      deleteLifetime.current.abort();
      setDeleting(false);
      setConfirmingDelete(false);
      reportInterruptedWrite('sight.deleteQuestionFailed');
    }
  }, [canReadCloud]);

  const visibleSource = editing ? sourceMode : 'saved';
  const candidates = useMemo(() => scores.filter(score => (score.musicXmlCount ?? score.attachmentCount ?? 0) > 0), [scores]);
  const score = visibleSource === 'library' ? candidates.find(row => row.id === scoreId) : undefined;
  const attachments = useLibraryAttachments(choirId, score ? [score] : [], Boolean(score) && canReadCloud, sessionId, owner);
  const files = attachments.items.filter(file => file.kind === 'musicxml' && !file.trashExpiresAt)
    .sort((left, right) => Number(right.source === 'generated') - Number(left.source === 'generated'));
  const fileKey = (file: (typeof files)[number]) => `${file.id}:${file.revision}`;
  const attachment = files.find(file => fileKey(file) === fileChoice) ?? (!fileChoice && files.length === 1 ? files[0] : undefined);
  const version = saved?.version ?? 1;
  let source: MelodySource | null = null;
  if (visibleSource === 'saved' && saved) {
    source = { kind: 'cloud', publicPractice, scope: { userId, choirId, sessionId }, question: saved };
  } else if (visibleSource === 'upload' && upload) source = { kind: 'upload', choirId, locale, ...upload };
  else if (visibleSource === 'library' && score && attachment) source = { kind: 'library', playback: { attachment, score, choirId, ownerKey: owner, sessionId } };
  const loaded = useMelodySource(source, canReadCloud, {
    onMemberDenied, onCopySaved,
    onQuestionMissing: (id, signal) => { void onQuestionChange(id, null, signal); },
    onUploadUnavailable: () => showFailure(online ? 'validationFailure' : 'validationOffline'),
  });
  const { bytes: loadedBytes, name: loadedName } = loaded;
  const last = lastChoice ?? (loaded.document?.visits.length ?? 1) - 1;
  const options = useMemo(() => {
    const document = loaded.document;
    return !rhythm && document ? document.singingVoices.map(voice => ({
      voice, melody: buildMelody(document, voice, first, last, beats),
    })) : [];
  }, [loaded.document, first, last, beats, rhythm]);
  const rhythmOptions = useMemo(() => {
    const document = loaded.document;
    return rhythm && document ? document.rhythmVoices.map(voice => ({
      voice, timeline: buildRhythmTimeline(document, voice, first, last, beats),
    })) : [];
  }, [loaded.document, first, last, beats, rhythm]);
  const rhythmVoiceLabel = (voice: MelodyVoice) => {
    const name = voice.name || t('sight.part', { number: voice.track + 1 });
    return voice.multiple ? t('sight.voiceDetail', { name, staff: voice.staff + 1, voice: voice.voice + 1 }) : name;
  };
  const singingParts = useMemo(() => groupSingingParts(options.flatMap(({ voice, melody }) =>
    typeof melody === 'string' ? [] : [{ voice, melody }]),
  voice => voice.name || t('sight.part', { number: voice.track + 1 })), [options, t]);
  const parts = !editing && saved?.singing ? singingParts.flatMap(part => {
    const item = saved.singing?.parts.find(item => String(item.track) === part.id);
    return item ? [{ ...part, tag: item.tag }] : [];
  }) : singingParts;
  const allTapVoices: RhythmOption[] = rhythmOptions.flatMap(({ voice, timeline }) =>
    typeof timeline === 'string' ? [] : [{ voice, timeline, label: rhythmVoiceLabel(voice) }]);
  const tapVoices = !editing && saved?.singing ? allTapVoices.filter(({ voice }) =>
    saved.singing?.parts.some(part => part.voices.includes(voice.id))) : allTapVoices;
  const allParts = rhythm ? [...new Map(allTapVoices.map(({ voice }) => [voice.track, {
    id: String(voice.track), label: voice.name || t('sight.part', { number: voice.track + 1 }),
  }])).values()] : singingParts;
  const partKey = (part: { id: string; label: string }) => JSON.stringify([part.id, part.label]);
  const checked = allParts.filter(part => !selection || selection.includes(partKey(part)));
  if (!editing && question && saved && question.snapshot.editToken !== saved.snapshot.editToken && question.version === saved.version) {
    setSaved(question);
    setTitleOverride(question.title);
  }
  const choices = rhythm ? tapVoices.map(({ voice, label }) => ({ id: voice.id, label })) : parts;
  const preferred = !editing && !voiceChoice ? preferredPracticePart(choices, preference) : undefined;
  const chosenId = preferred?.id ?? voiceChoice;
  const selected = selectSingingPart(parts, chosenId);
  const playback = useSingingBacking(loaded.document, editing || rhythm ? undefined : selected);
  const selectedRhythm = tapVoices.find(option => option.voice.id === chosenId) ?? tapVoices[0];
  const choosePart = (id: string) => {
    setVoiceChoice(id);
    const part = choices.find(part => part.id === id);
    if (!preferenceKey || !part) return;
    try { localStorage.setItem(preferenceKey, partKey(part)); } catch { /* Selection still works in memory. */ }
  };
  const playable = Boolean(selected || selectedRhythm);
  const visitLabel = (index: number) => {
    const visit = loaded.document?.visits[index];
    return visit?.visit ? t('sight.measureVisit', { measure: visit.number, visit: visit.visit }) : t('sight.measureNumber', { measure: visit?.number ?? index + 1 });
  };
  const resetForSourceChange = () => {
    // Match the new source again without discarding the question title or regrouping a published question.
    if (!saved) {
      setDestination(undefined);
      setPieceName(undefined);
    }
    setVoiceChoice(''); setFirst(0); setLastChoice(undefined); setBeats({}); feedback.dismiss();
  };
  const changeSourceMode = (mode: SourceMode) => {
    setSourceMode(mode); resetForSourceChange(); setInvalidUpload(false); setUpload(null);
    if (mode === 'saved' && saved) {
      setFirst(saved.first); setLastChoice(saved.last);
      setBeats({ firstBeat: saved.firstBeat, lastBeat: saved.lastBeat });
    }
  };
  const changeUpload = (file: File | null) => {
    setUpload(null); setInvalidUpload(false); resetForSourceChange();
    if (!file) return;
    if (!attachmentNameSchema.safeParse(file.name).success || attachmentFormat(file.name)?.kind !== 'musicxml'
        || file.size === 0 || file.size > SIGHT_SINGING_SCORE_MAX_BYTES) { setInvalidUpload(true); return; }
    setUpload({ key: crypto.randomUUID(), file });
  };
  const range = first === last ? visitLabel(first) : t('measureRange', { start: visitLabel(first), end: visitLabel(last) });
  const visits = loaded.document?.visits;
  const firstVisit = visits?.[first], lastVisit = visits?.[last];
  const uploadedName = source?.kind === 'upload' && loadedName
    ? loaded.document?.score.title.trim() || loaded.document?.score.subTitle.trim()
      || loadedName.replace(/\.(?:musicxml|mxl|xml)$/i, '').trim() || loadedName : '';
  const pdf = score ?? (sourceMode === 'saved' && scores.find(item => item.id === saved?.scoreId));
  const scoreName = pdf ? scoreDisplayName(pdf.fileName) : uploadedName || currentPiece?.name || '';
  const nameRange = visits && firstVisit && lastVisit
    ? first === 0 && last === visits.length - 1 && beats.firstBeat == null && beats.lastBeat == null ? t('sight.wholePiece')
      : first === last || firstVisit.visit || lastVisit.visit ? range
      : t('sight.questionMeasureRange', { first: firstVisit.number, last: lastVisit.number })
    : '';
  const title = titleOverride ?? nameRange;
  // Only an unambiguous binding to this exact library source can supply a default.
  const matches = score && attachment ? groups.filter(group => group.items.some(item =>
    item.scoreId === score.id && item.attachmentId === attachment.id)) : [];
  const destination = choice ?? (saved ? '' : matches.length === 1 ? matches[0].id : 'new');
  // Freeze an implicit legacy group when replacing its source.
  const target = destination === '' && saved && currentPiece && sourceMode !== 'saved'
    ? saved : groups.find(group => group.id === destination)?.items[0];
  const pieceName = customName ?? scoreName.trim().slice(0, 80).replace(/[\uD800-\uDBFF]$/u, '');
  const invalidName = !title.trim() || (destination === 'new' ? !pieceName.trim()
    : Boolean(destination && destination !== 'none' && !target));
  const invalidSelection = invalidName || !checked.length;
  const editable = canEditQuestion ?? saved?.canEdit ?? canPublishOfficial;
  const save = async () => {
    if (invalidSelection || !canReadCloud || !title.trim() || !source || !loadedBytes || !loadedName || !playable || saveLifetime.current || deleteLifetime.current || (saved && !editable)) return;
    const controller = new AbortController();
    saveLifetime.current = controller;
    const current = captureNavigationIdentity();
    setSaving(true); feedback.dismiss();
    try {
      const headers: Record<string, string> = { 'x-same-page-owner-user-id': userId };
      const payload = { title: title.trim(), first, last, expectedVersion: saved?.version ?? null,
        tracks: checked.map(part => Number(part.id)),
        tags: Object.fromEntries(checked.flatMap(part => {
          const tag = tags[partKey(part)]?.trim();
          return tag ? [[part.id, tag]] : [];
        })),
        destination: destination === 'new' ? { name: pieceName.trim() } : destination === 'none' || (destination === '' && !currentPiece && sourceMode !== 'saved') ? null
          : target ? { questionId: target.id, editToken: target.snapshot.editToken } : undefined,
        ...(beats.firstBeat != null || saved?.firstBeat != null ? { firstBeat: beats.firstBeat ?? null } : {}),
        ...(beats.lastBeat != null || saved?.lastBeat != null ? { lastBeat: beats.lastBeat ?? null } : {}),
        ...(saved?.snapshot && { expectedEditToken: saved.snapshot.editToken }),
        ...(publicPractice ? { publication: 'official' } : !saved && { publication: canPublishOfficial ? publication : 'member' }) };
      let body: BodyInit;
      if (source.kind === 'library' || source.kind === 'cloud') {
        const fields = source.kind === 'cloud' ? { reuseSnapshot: true } : {
          scoreId: source.playback.score.id, attachmentId: source.playback.attachment.id, revision: source.playback.attachment.revision,
        };
        headers['content-type'] = 'application/json';
        body = JSON.stringify({ ...payload, ...fields });
      } else {
        const form = new FormData();
        form.set('fields', JSON.stringify(payload));
        form.set('file', new Blob([loadedBytes]), loadedName);
        body = form;
      }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
      const response = await diagnosticFetch(`${publishedPath(choirId, exerciseType)}/${questionId}${publicPractice ? '?audience=public' : ''}`, { method: 'PUT', signal, headers, body });
      signal.throwIfAborted();
      if (current()) {
        if (response.status === 401) onMemberDenied();
        if (response.status === 403) revalidateAccess(); // An edit denial can be narrower than membership.
      }
      if (response.status === 409 && current()) {
        revalidateAccess();
        feedback.setMessage(t('sight.changed'), { duration: 8000 });
        return;
      }
      if (!response.ok) throw new Error('publish_question_failed');
      const { question: next } = await parseDiagnosticResponse(response, publishedQuestionResponseSchema);
      if (!controller.signal.aborted && current()) await onQuestionChange(next.id, next, controller.signal);
      if (!controller.signal.aborted && current()) {
        setTitleOverride(next.title); setFirst(next.first); setLastChoice(next.last);
        setBeats({ firstBeat: next.firstBeat, lastBeat: next.lastBeat });
        setScoreId(next.scoreId ?? ''); setFileChoice(next.attachmentId ? `${next.attachmentId}:${next.revision}` : '');
        setSaved(next); setSourceMode('saved'); setUpload(null); setEditing(false);
      }
    } catch { if (!controller.signal.aborted && current()) showFailure('sight.publishError'); }
    finally { saveLifetime.current = null; if (!controller.signal.aborted) setSaving(false); }
  };
  const remove = async () => {
    const editToken = saved?.snapshot.editToken;
    if (!saved || !editToken || !editable || !canReadCloud || saveLifetime.current || deleteLifetime.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    const current = captureNavigationIdentity();
    deleteLifetime.current = controller;
    setDeleting(true); feedback.dismiss();
    try {
      const response = await diagnosticFetch(`${publishedPath(choirId, exerciseType)}/${encodeURIComponent(saved.id)}${publicPractice ? '?audience=public' : ''}`, {
        method: 'DELETE', signal, headers: { 'content-type': 'application/json', 'x-same-page-owner-user-id': userId },
        body: JSON.stringify({ editToken }),
      });
      signal.throwIfAborted();
      if (!current()) return;
      if (response.status === 401) { onMemberDenied(); return; }
      if (response.status === 403 || response.status === 409) revalidateAccess();
      if (!response.ok) throw new Error('delete_question_failed');
      await onQuestionChange(saved.id, null, controller.signal);
      if (!controller.signal.aborted && current()) {
        if (!publicPractice) revalidatePracticeResults({ owner, choirId }, saved.id, exerciseType);
        onBack();
      }
    } catch {
      if (!controller.signal.aborted && current()) showFailure('sight.deleteQuestionFailed');
    } finally {
      deleteLifetime.current = null;
      if (!controller.signal.aborted && current()) { setDeleting(false); setConfirmingDelete(false); }
    }
  };
  const status = score && attachments.statusFor(score.id);
  const needsSource = visibleSource === 'library' && ((!score && Boolean(scoreId)) || (score && status === 'ready' && !attachment && Boolean(fileChoice)));
  const issue = !playable && loaded.document
    ? rhythm ? rhythmOptions[0]?.timeline ?? 'noTargets' : options[0]?.melody ?? 'noMelody'
    : null;
  const canEdit = !editing && editable;
  const sameLibrary = sourceMode === 'library' && saved && score?.id === saved.scoreId &&
    attachment?.id === saved.attachmentId && attachment?.revision === saved.revision;
  const replace = Boolean(saved && (sourceMode !== 'saved' && !sameLibrary || first !== saved.first || last !== saved.last ||
    (beats.firstBeat ?? null) !== (saved.firstBeat ?? null) || (beats.lastBeat ?? null) !== (saved.lastBeat ?? null)));
  const badUpload = invalidUpload || loaded.invalidUpload;
  const retryUpload = source?.kind === 'upload' && loaded.failed && !badUpload;
  const readingSource = status === 'loading' || Boolean(source && !loaded.failed && !loaded.document);
  const downloadPercent = loaded.download?.percent;
  const openingMessage = t(downloadPercent === undefined ? 'sight.loading' : 'downloadingScore');
  const preview = readingSource || Boolean(loaded.document?.visits.length);
  const versionSuffix = version > 1 ? ` · ${versionTag(version)}` : '';
  const settingsOpen = panel === 'settings';
  const scoresOpen = panel === 'scores';
  const waitingQuestion = publicPractice ? undefined : saved?.id;
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const update = () => setRevision(n => n + 1);
    window.addEventListener(pendingResultEvent, update);
    return () => window.removeEventListener(pendingResultEvent, update);
  }, []);
  const waiting = useLiveQuery(() => waitingQuestion
    ? pendingForQuestion(userId, choirId, waitingQuestion, rhythm).catch(() => []) : [],
    [userId, choirId, waitingQuestion, rhythm, revision]) ?? [];
  const hasWaiting = waiting.length > 0 && waiting[0].questionId === waitingQuestion;
  const showScores = !publicPractice && saved && (canReadCloud || hasWaiting) && playable;
  const mixerOpen = panel === 'mixer';
  const changeMixer = (open: boolean) => {
    setPanel(open ? 'mixer' : null);
    if (!open) requestAnimationFrame(() => {
      // Replay can finish while the mixer dialog is still open.
      const trigger = mixerButton.current;
      if (trigger && getComputedStyle(trigger).visibility === 'hidden') settingsButton.current?.focus({ preventScroll: true });
    });
  };
  const panelOpen = settingsOpen || mixerOpen || Boolean(showScores && scoresOpen);
  const board: PracticeBoard | undefined = showScores ? {
    localOnly: !canReadCloud, open: scoresOpen, close: () => setPanel(null), title: saved.title, target: rankingButton,
    render: (voiceId, completion, attempt) => <>
      {!completion && hasWaiting && <div className="practice-waiting">
        <strong>{t('resultSheet.queued')}</strong>
        <ul>{waiting.map(item => <WaitingScore key={item.result.id} userId={userId} item={item}
          online={canReadCloud && online} showVersion={version > 1} />)}</ul>
      </div>}
      {canReadCloud && <PublishedResults hasWaiting={hasWaiting} key={`${saved.id}:${version}:${voiceId}:${completion}`}
      reads={{ owner, choirId, canReadCloud, onMemberDenied }} userId={userId} questionId={saved.id}
      version={version} rhythm={rhythm} voiceId={voiceId} completion={completion} attempt={attempt}
      voices={choices} />}</>,
  } : undefined;
  const titleField = <div className="challenge-form-field">
    <label htmlFor={`${id}-name`}>{t('sight.name')}</label>
    <input id={`${id}-name`} name="title" value={title} maxLength={SIGHT_SINGING_QUESTION_NAME_MAX_LENGTH} disabled={saving} required
      onChange={event => {
        const value = event.target.value;
        setTitleOverride(value);
        event.target.setCustomValidity(value && !value.trim() ? t('sight.nameRequired') : '');
      }} />
  </div>;
  async function shareQuestion() {
    const url = new URL('/app' + practicePath(choirId, exerciseType, questionId), window.location.origin).href;
    if (navigator.share) {
      try { await navigator.share({ url }); return; }
      catch (error) { if (error instanceof Error && error.name === 'AbortError') return; }
    }
    try {
      await navigator.clipboard.writeText(url);
      feedback.setMessage(t('sight.linkCopied'), { duration: 4000 });
    } catch {
      window.prompt(t('sight.shareQuestion'), url);
    }
  }
  const exerciseLabel = t(rhythm ? 'rhythmPractice' : 'sightPractice');
  const groupName = destination === 'new' ? pieceName.trim() : destination === '' ? currentPiece?.name : target && questionPiece(target)?.name;
  const practiceContext = saved && (currentPiece?.name || publisherLabel(saved.publisher, t));
  const editorSubtitle = step === 2 ? [exerciseLabel, groupName || t('sight.unfiled'), title.trim()].join(' · ') : exerciseLabel;
  const editQuestion = () => {
    setPanel(null);
    setStep(0); setDestination(undefined); setPieceName(undefined);
    const entries = saved?.singing?.parts.map(({ track, name, tag }) =>
      [JSON.stringify([String(track), name || t('sight.part', { number: track + 1 })]), tag ?? ''] as const) ?? [];
    setSelection(saved?.singing?.restricted ? entries.map(([key]) => key) : undefined);
    setTags(Object.fromEntries(entries));
    setSourceMode('saved'); setEditing(true);
  };
  return <div className="app-page challenge-workspace" data-rhythm={rhythm || undefined} data-practice={!editing || undefined}>
    <TaskHeader title={<span ref={heading} tabIndex={-1} id={`${id}-heading`}>{editing ? t(saved ? 'sight.edit' : 'sight.create') : saved?.title}</span>}
      subtitle={editing || !saved ? editorSubtitle : `${practiceContext}${versionSuffix}${offlineReady ? ` · ${libraryMessages('localStorageAvailableOffline')}` : ''}`}
      backTo={`/choirs/${choirId}`} onBack={editing ? backFromEditor : onBack}
      backLabel={t(editing && step ? 'sight.previousStep' : 'sight.backToQuestions')}
      actions={!editing && <div className="challenge-header-actions">
        {rhythm && <div className="rhythm-actions" ref={setRhythmActions} />}
        <div className="challenge-standard-actions">
          {!publicPractice && saved && <button type="button" className="icon-button" aria-label={t('sight.shareQuestion')} title={t('sight.shareQuestion')}
            onClick={() => void shareQuestion()}><Share2 size={18} aria-hidden="true" /></button>}
          {canEdit && <button type="button" className="icon-button challenge-edit" aria-label={t('sight.edit')} title={t('sight.edit')}
            onClick={editQuestion}><Pencil size={18} aria-hidden="true" /></button>}
          {(board || !publicPractice && saved && canReadCloud && readingSource) && <button type="button" ref={rankingButton} className="icon-button" aria-label={t('sight.bestResults')}
            data-waiting-score={hasWaiting || undefined} aria-description={hasWaiting ? t('resultSheet.queued') : undefined}
            title={t('sight.bestResults')} aria-haspopup="dialog" disabled={!board || audioBusy || measuring} data-score-pending={!board || undefined}
            onClick={() => setPanel('scores')}><Trophy size={18} aria-hidden="true" /></button>}
        </div>
        <div className="practice-review-mixer">
          <PracticePanel title={t('sight.mixer')} compact icon={<SlidersHorizontal size={19} aria-hidden="true" />}
            triggerRef={mixerButton} isOpen={mixerOpen} onOpenChange={changeMixer}>
            <div className="practice-mixer">
              {rhythm ? <>
                <PracticeVolume title={t('rhythm.replayTaps')} value={rhythmMix.taps} onChange={taps => setRhythmMix(current => ({ ...current, taps }))} />
                <PracticeVolume title={t('sight.replayAnswer')} value={rhythmMix.answer} onChange={answer => setRhythmMix(current => ({ ...current, answer }))} />
              </> : <SingingReviewVolumes mix={audioMix[0]} setMix={audioMix[1]} />}
            </div>
          </PracticePanel>
        </div>
        <PracticePanel title={t('settings')} compact disabled={rhythm && audioBusy} icon={<Settings size={20} aria-hidden="true" />}
          triggerRef={settingsButton} isOpen={settingsOpen} onOpenChange={open => setPanel(open ? 'settings' : null)}>
          <div ref={setReviewTools} className="practice-review-tools" />
          {canEdit && <button type="button" className="text-button practice-review-edit" onClick={editQuestion}>
            <Pencil size={16} aria-hidden="true" />{t('sight.edit')}
          </button>}
          {rhythm ? <RhythmLatencySetting {...rhythmLatency} />
            : <ChallengePracticeSettings hasBacking={!!playback && !playback.unavailable} pitchTraceEnabled={pitchTraceEnabled} setPitchTraceEnabled={setPitchTraceEnabled}
              showSolfege={showSolfege} setShowSolfege={setShowSolfege}
              mix={audioMix[0]} setMix={audioMix[1]} audioBusy={audioBusy} measuring={measuring} onMeasure={setMeasuring} />}
        </PracticePanel>
      </div>} />
    <main className="page-shell challenge-page">
      {resultNotice}
      <FeedbackMessage feedback={feedback} />
      {editing && <form className="challenge-form singing-editor" aria-labelledby={`${id}-heading`} onSubmit={event => {
        event.preventDefault();
        if (step === 0 && playable) setStep(1);
        else if (step === 1 && !invalidName) setStep(2);
        else if (step === 2) void save();
      }}>
        <ol className="question-steps">
          {[t('sight.pickScore'), t('sight.naming'), t('sight.release')].map((label, index) =>
            <li key={index} ref={step === index ? currentStep : undefined} tabIndex={-1} aria-current={step === index ? 'step' : undefined}><span>{index + 1}</span>{label}</li>)}
        </ol>
        <div className="challenge-form-sources" hidden={step !== 0}>
          <div className="challenge-form-field">
            <label htmlFor={`${id}-source`}>{t('sight.questionSource')}</label>
            <select id={`${id}-source`} name="source" value={sourceMode} disabled={saving} onChange={event => changeSourceMode(event.target.value as SourceMode)}>
              {saved && <optgroup label={t('sight.keepSnapshot')}><option value="saved">{saved.snapshot.name}{versionSuffix}</option></optgroup>}
              <optgroup label={t('sight.chooseLibrarySource')}><option value="library">{driveName}</option></optgroup>
              <option value="upload">{t('sight.uploadSource')}</option>
            </select>
          </div>
          {sourceMode === 'upload' && <div className="challenge-form-field">
            <label htmlFor={`${id}-upload`}>{t('sight.uploadSource')}</label>
            <input id={`${id}-upload`} name="upload" type="file" accept={attachmentAccept('musicxml')} onChange={event => changeUpload(event.target.files?.[0] ?? null)}
              disabled={saving} required aria-invalid={badUpload || undefined} aria-describedby={badUpload ? `${id}-upload-error` : undefined} />
            {badUpload && <p id={`${id}-upload-error`} role="alert" className="challenge-error">{t('sight.invalidSourceFile')}</p>}
            {retryUpload && <button type="button" className="secondary-button challenge-upload-retry" disabled={!online}
              onClick={() => { feedback.dismiss(); loaded.retry(); }}>{t('sight.tryLoad')}</button>}
          </div>}
          {sourceMode === 'library' && <>
            <div className="challenge-form-field">
              <label htmlFor={`${id}-score`}>{t('sight.score')}</label>
              <select id={`${id}-score`} name="score" value={score?.id ?? ''} disabled={saving} required onChange={event => { setScoreId(event.target.value); setFileChoice(''); resetForSourceChange(); }}>
                <option value="">{t('sight.chooseScore')}</option>
                {candidates.map(item => <option key={item.id} value={item.id}>{item.fileName}</option>)}
              </select>
              {!candidates.length && <small>{t('sight.noScores')}</small>}
            </div>
            {status === 'ready' && <div className="challenge-form-field">
              <label htmlFor={`${id}-files`}>{t('musicXmlScore')}</label>
              <select id={`${id}-files`} name="attachment" value={attachment ? fileKey(attachment) : ''} disabled={saving} required onChange={event => { setFileChoice(event.target.value); resetForSourceChange(); }}>
                <option value="">{t(files.length ? 'sight.chooseFile' : 'sight.noFiles')}</option>
                {files.map(file => <option key={file.id} value={fileKey(file)}>{file.source === 'generated' ? t('generatedBadge') : file.name}</option>)}
              </select>
            </div>}
          </>}
        </div>
        {step === 0 && preview && <QuestionRangeEditor document={loaded.document}
          first={first} last={last} beats={beats} disabled={saving} formatMeasure={visitLabel}
          onRangeChange={(start, end, nextBeats) => { setFirst(start); setLastChoice(end); setBeats(nextBeats); }} />}
        {step === 1 && <div className="challenge-form-sources">
          <div className="challenge-form-field">
            <label htmlFor={id + '-piece'}>{t('sight.piece')}</label>
            <select id={id + '-piece'} disabled={saving} value={destination} onChange={event => setDestination(event.target.value)}>
              {saved && <option value="">{currentPiece?.name ?? t('sight.unfiled')}</option>}
              {groups.map(group =>
                <option key={group.id} value={group.id}>{group.name}</option>)}
              <option value="new">{t('sight.newPiece')}</option>
              {(!saved || currentPiece) && <option value="none">{t('sight.unfiled')}</option>}
            </select>
          </div>
          {destination === 'new' && <div className="challenge-form-field">
            <label htmlFor={id + '-piece-name'}>{t('sight.pieceName')}</label>
            <input id={id + '-piece-name'} required disabled={saving} maxLength={80} value={pieceName} onChange={event => { setDestination('new'); setPieceName(event.target.value); }} />
          </div>}
          {titleField}
        </div>}
        {step === 2 && allParts.length > 0 && <fieldset className="singing-parts" disabled={saving}>
          <legend>{t('sight.parts')}</legend>
          <div className="singing-part-grid">{allParts.map(part => <PartRow key={partKey(part)} label={part.label}
            checked={checked.includes(part)} tag={tags[partKey(part)] ?? ''}
            onTag={tag => setTags(current => ({ ...current, [partKey(part)]: tag }))}
            onToggle={enabled => setSelection(enabled ? [...checked, part].map(partKey)
              : checked.filter(item => item !== part).map(partKey))} />)}</div>
          {selection && (!checked.length || checked.length < selection.length) && <small role="status">{t('sight.checkParts')}</small>}
        </fieldset>}
        {step === 2 && publicPractice && <p>{t('sight.publicScope')}</p>}
        {step === 2 && !publicPractice && !saved && canPublishOfficial && <fieldset className="challenge-publish-role" disabled={saving}>
          <legend>{t('sight.publishIdentity')}</legend>
          <div className="singing-part-grid">
            <label><input type="radio" name="publication" value="member" checked={publication === 'member'}
              onChange={() => setPublication('member')} />{t('sight.publishAsSelf')}</label>
            <label><input type="radio" name="publication" value="official" checked={publication === 'official'}
              onChange={() => setPublication('official')} />{t('sight.officialPublisher')}</label>
          </div>
        </fieldset>}
        {step === 2 && online && !canReadCloud && <button type="button" className="secondary-button" onClick={retryConnection}>{entry('identity.retryConnection')}</button>}
        <div className="challenge-actions">
          {step > 0 && <button type="button" className="secondary-button" disabled={saving || deleting} onClick={backFromEditor}>{t('sight.previousStep')}</button>}
          {step < 2
            ? <button type="submit" className="primary-button" disabled={step === 0 ? !playable : invalidName}>{t('sight.nextStep')}</button>
            : <button type="submit" className="primary-button"
                disabled={invalidSelection || saving || deleting || !canReadCloud || !playable || (Boolean(saved) && !editable)}>{t(publicPractice ? 'sight.publishPublic' : replace ? 'sight.replacePublished' : saved ? 'sight.updatePublished' : 'sight.publish')}</button>}
        </div>
        {step === 2 && saved?.snapshot.editToken && editable && <button type="button" className="singing-delete"
          disabled={saving || deleting || !canReadCloud} onClick={() => { feedback.dismiss(); setConfirmingDelete(true); }}>
          <Trash2 size={17} aria-hidden="true" />{t('sight.deleteQuestion')}
        </button>}
      </form>}
      {!editing && readingSource && <div className="challenge-source-loading">
        <PendingText>
          <span className="challenge-source-caption" aria-hidden="true">{openingMessage}
            {downloadPercent !== undefined && <span>
              {new Intl.NumberFormat(locale, { style: 'percent' }).format(downloadPercent / 100)}
            </span>}
          </span>
          <progress aria-label={openingMessage} max={100} value={downloadPercent} />
        </PendingText>
      </div>}
      {(status === 'error' || status === 'unavailable') && <div>
        <p role="alert" className="challenge-error">{t('sight.sourceError')}</p>
        <button type="button" className="secondary-button" disabled={!online} onClick={canReadCloud ? attachments.retry : retryConnection}>{t('sight.tryLoad')}</button>
      </div>}
      {needsSource && <p role="alert" className="challenge-error">{t('sight.sourceChanged')}</p>}
      {loaded.failed && source?.kind !== 'upload' && <div>
        <p role="alert" className="challenge-error">{t('sight.sourceError')}</p>
        <button type="button" className="secondary-button" disabled={!online}
          onClick={canReadCloud ? loaded.retry : retryConnection}>{t('sight.tryLoad')}</button>
      </div>}
      {typeof issue === 'string' && <p role="alert" className="challenge-error">{t(issue === 'noTargets' ? 'rhythm.noTargets' : `sight.${issue}`)}</p>}
      <ConfirmDialog busy={deleting} onClose={() => setConfirmingDelete(false)} confirmation={confirmingDelete && saved ? {
        title: t('sight.deleteQuestion'), message: t('sight.deleteQuestionConfirm', { title: saved.title }),
        action: t('sight.deleteQuestion'), destructive: true, onConfirm: remove,
      } : null} />
      {!editing && loaded.document && selectedRhythm && <RhythmRun practiceCue={practiceCue} actions={rhythmActions}
        document={loaded.document} selected={selectedRhythm} voices={tapVoices} selectVoice={choosePart} visitLabel={visitLabel} mix={rhythmMix} reviewTools={reviewTools}
        delay={rhythmLatency.value} delayMode={rhythmLatency.mode} questionVersion={version} panelOpen={panelOpen} onAudioBusy={setAudioBusy}
        onResult={attempt => saved ? onResult(saved.id, attempt) : Promise.resolve(undefined)}
        board={board} />}
      {!editing && loaded.document && selected && <ChallengeRun playback={playback} practiceCue={practiceCue} document={loaded.document} selected={selected} parts={parts}
        selectPart={choosePart} questionVersion={version} panelOpen={panelOpen}
        pitchTraceEnabled={pitchTraceEnabled} showSolfege={showSolfege} mix={audioMix[0]} reviewTools={reviewTools}
        onScored={attempt => saved ? onResult(saved.id, attempt) : Promise.resolve(undefined)} onAudioBusy={setAudioBusy}
        board={board}
        measuring={measuring} onMeasure={setMeasuring} />}
    </main>
  </div>;
}
