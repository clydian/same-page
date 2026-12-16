import { useLocation, useParams } from 'react-router-dom';
import { TaskHeader } from '../components/task-header';
import Metronome from './metronome';

export default function MetronomePage() {
  const { choirId } = useParams();
  const { search } = useLocation();
  return <Metronome renderHeader={(title, onBack) =>
    <TaskHeader title={title} backTo={`${choirId ? `/choirs/${choirId}` : ''}/tools${search}`} onBack={onBack} />
  } />;
}
