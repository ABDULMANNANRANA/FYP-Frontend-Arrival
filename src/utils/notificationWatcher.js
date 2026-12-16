import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiClient } from './apiClient';
import { showGroupArrivalNotification } from './reminderScheduler';
import { isCurrentRoute, navigate } from '../navigation/navigationRef';

const POLL_MS = 15000;

/** Polls the existing notification inbox while the signed-in app is active. */
export const startGroupArrivalNotificationWatcher = () => {
  let stopped = false;
  let inFlight = false;
  let timer = null;
  let lastId = null;
  let userId = null;
  let subscription = null;
  let storageKey = null;

  const poll = async () => {
    if (stopped || inFlight || AppState.currentState !== 'active') return;
    inFlight = true;
    try {
      userId = userId || await AsyncStorage.getItem('userId');
      if (!userId) return;
      storageKey = storageKey || `@group_arrival_notification_cursor:${userId}`;
      if (lastId === null) {
        const saved = await AsyncStorage.getItem(storageKey);
        lastId = saved == null ? 0 : Number(saved) || 0;
      }
      const response = await apiClient('/Notification/GetNotifications');
      const rows = Array.isArray(response) ? response : [];
      const events = rows
        .filter(row => ['GroupArrived', 'DemoGroupArrived'].includes(row?.type))
        .sort((a, b) => Number(a.id) - Number(b.id));

      // On a fresh install, seed the cursor to the latest existing alert so
      // old inbox entries do not pop up as if they just happened.
      if (lastId === 0 && events.length) {
        lastId = Math.max(...events.map(row => Number(row.id) || 0));
        await AsyncStorage.setItem(storageKey, String(lastId));
        return;
      }

      for (const row of events) {
        const id = Number(row.id);
        if (!Number.isSafeInteger(id) || id <= lastId) continue;
        const isDemo = row.type === 'DemoGroupArrived';
        const alert = {
          id,
          taskId: row.taskId,
          userId,
          taskTitle: row.taskTitle,
          isDemo,
          title: isDemo ? 'DEMO MODE: Group arrival' : 'All group members arrived',
          message: row.message,
        };
        let opened = false;
        const alreadyOpen = isCurrentRoute('GroupArrivalAlarmScreen', params =>
          String(params?.taskId) === String(alert.taskId),
        );
        opened = alreadyOpen || navigate('GroupArrivalAlarmScreen', alert);
        if (!opened) showGroupArrivalNotification(alert);
        lastId = id;
      }
      if (storageKey && lastId !== null) await AsyncStorage.setItem(storageKey, String(lastId));
    } catch (_) {
      // Keep the existing inbox and retry on the next foreground poll.
    } finally {
      inFlight = false;
    }
  };

  poll();
  timer = setInterval(poll, POLL_MS);
  subscription = AppState.addEventListener('change', state => {
    if (state === 'active') poll();
  });

  return () => {
    stopped = true;
    if (timer) clearInterval(timer);
    subscription?.remove?.();
  };
};
