import { practiceLeaderboard } from './practice-leaderboard';
import { practiceResultRoutes } from './practice-result-storage';

export const sightSingingResultRoutes = practiceResultRoutes('sight-singing', context => practiceLeaderboard(context, 'sight-singing'));
