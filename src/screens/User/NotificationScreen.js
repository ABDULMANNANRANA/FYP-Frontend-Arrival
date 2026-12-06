/**
 * NotificationScreen — NOTIFICATION INBOX (FIXED + REDESIGNED)
 * =================================================================
 * COPY-PASTE: replace  src/screens/User/NotificationScreen.js
 * with this file. Companion files (same package):
 *   - src/utils/notificationWatcher.js   (NEW — pop-up engine)
 *   - src/navigation/MainStack.js        (starts the watcher)
 *   - src/utils/reminderScheduler.js     (routes pop-up taps here)
 *   - backend NotificationController.cs  (adds groupId/groupName,
 *                                         delete + clear-read APIs)
 * No other file needs to change. GitHub untouched.
 *
 * WHY NOTIFICATIONS "DID NOT POP UP" (root causes fixed here):
 *  1. The old screen fetched ONLY on focus and, on ANY error, wiped
 *     the whole list (setNotifications([])) and showed an Alert — so
 *     one failed request made the inbox look empty forever.
 *  2. Nothing refreshed while you stayed on the screen, and there was
 *     no pull-to-refresh, so new "task created / done" notifications
 *     never appeared until you left and came back.
 *  3. Tapping a notification always opened the PERSONAL task overview,
 *     even for group tasks (backend never sent groupId/groupName).
 *  4. There was no local pop-up for server notifications at all —
 *     that half lives in utils/notificationWatcher.js, which watches
 *     for new unread notifications (TaskCreated, TaskDone,
 *     TaskPicked, TaskIgnored, TaskAssigned, TaskForwarded,
 *     Mention, TaskUpdated) and fires a real heads-up pop-up.
 *
 * WHAT THIS SCREEN DOES NOW:
 *  * Loads GET /api/Notification/GetNotifications, auto-refreshes
 *    silently every 15 s while open + pull-to-refresh.
 *  * Errors keep the existing list and show a Retry banner (no wipe,
 *    no alert spam). Session expiry still routes to Login.
 *  * Professional inbox UI: navy header with unread badge, All/Unread
 *    filter, Today / Yesterday / Earlier sections, per-type icon,
 *    color and label, sender avatar, relative time ("5m ago").
 *  * Tap = mark read + open the correct overview (group vs personal).
 *  * Per-item delete, "mark all read", and "clear read" actions.
 */

import React, { useCallback, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  SectionList,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import Icon from '@react-native-vector-icons/ionicons';

import { apiClient } from '../../utils/apiClient';
import { clearSession } from '../../utils/session';
import { useTheme } from '../../context/ThemeContext';

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------
const goToLogin = navigation => {
  clearSession().catch(() => {});
  navigation.reset({
    index: 0,
    routes: [
      {
        name: 'AuthStack',
        state: { routes: [{ name: 'Login' }] },
      },
    ],
  });
};

/** Map any backend Type string to a stable UI kind. */
const kindOf = rawType => {
  const type = String(rawType || '').toLowerCase();
  // "GroupArrived" must be matched BEFORE 'group', otherwise the generic
  // group rule swallows it. It must also be matched before 'done', since
  // the message body talks about finished arrivals.
  if (type.includes('arriv')) return 'arrival';
  if (type.includes('mention')) return 'mention';
  if (type.includes('forward')) return 'forward';
  if (type.includes('pick')) return 'picked';
  if (type.includes('ignor')) return 'ignored';
  if (type.includes('done') || type.includes('complet')) return 'done';
  if (type.includes('assign')) return 'assigned';
  if (type.includes('creat')) return 'created';
  if (type.includes('updat') || type.includes('edit')) return 'updated';
  if (type.includes('group') || type.includes('member')) return 'group';
  if (type.includes('time') || type.includes('reminder') || type.includes('alarm')) return 'time';
  return 'default';
};

const TYPE_META = {
  arrival: { label: 'EVERYONE ARRIVED', icon: 'people-circle', color: '#099D9F' },
  created: { label: 'TASK CREATED', icon: 'add-circle', color: '#2563EB' },
  assigned: { label: 'ASSIGNED TO YOU', icon: 'person-add', color: '#4F46E5' },
  done: { label: 'TASK COMPLETED', icon: 'checkmark-done-circle', color: '#16A34A' },
  picked: { label: 'TASK PICKED', icon: 'hand-left', color: '#0D9488' },
  ignored: { label: 'TASK IGNORED', icon: 'close-circle', color: '#DC2626' },
  mention: { label: 'MENTION', icon: 'at', color: '#0891B2' },
  forward: { label: 'FORWARDED TO YOU', icon: 'arrow-redo', color: '#EA580C' },
  updated: { label: 'TASK UPDATED', icon: 'create', color: '#7C3AED' },
  group: { label: 'GROUP', icon: 'people', color: '#9333EA' },
  time: { label: 'REMINDER', icon: 'alarm', color: '#D97706' },
  default: { label: 'NOTIFICATION', icon: 'notifications', color: '#64748B' },
};

/** "Just now" / "5m ago" / "3h ago" / "Yesterday" / "9 Nov 2026" */
const relativeTime = value => {
  if (!value) return '';
  const then = value instanceof Date ? value.getTime() : new Date(value).getTime();
  if (!Number.isFinite(then)) return '';
  const diff = Date.now() - then;
  if (diff < 60 * 1000) return 'Just now';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)}h ago`;

  const date = new Date(then);
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';

  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`;
};

const sectionOf = date => {
  if (!date || !Number.isFinite(date.getTime())) return 'Earlier';
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return 'Today';
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return 'Earlier';
};

const initialsOf = name => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
};

// ---------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------
const NotificationScreen = () => {
  const { theme, isDark } = useTheme();
  const navigation = useNavigation();

  const [notifications, setNotifications] = useState([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [filter, setFilter] = useState('all'); // 'all' | 'unread'

  const colors = useMemo(
    () => ({
      bg: isDark ? '#0B1220' : '#EEF3F9',
      card: isDark ? '#162032' : '#FFFFFF',
      cardSoft: isDark ? '#1C2A42' : '#F3F7FD',
      text: isDark ? '#F1F5F9' : '#0F172A',
      muted: isDark ? '#94A3B8' : '#64748B',
      border: isDark ? '#263650' : '#E2E8F0',
      primary: '#2563EB',
      primarySoft: isDark ? 'rgba(59,130,246,0.16)' : 'rgba(37,99,235,0.10)',
      heroBg: isDark ? '#132747' : '#1E40AF',
      navBg: theme?.bottomNav || (isDark ? '#0F172A' : '#111827'),
      danger: '#DC2626',
    }),
    [isDark, theme?.bottomNav],
  );

  const unreadCount = useMemo(
    () => notifications.filter(n => !n.isRead).length,
    [notifications],
  );
  const readCount = notifications.length - unreadCount;

  // -------------------------------------------------------------------
  // Load (silent = background refresh, keeps list + no spinner)
  // -------------------------------------------------------------------
  const fetchNotifications = useCallback(
    async ({ silent = false, isRefresh = false } = {}) => {
      if (isRefresh) setRefreshing(true);
      try {
        const data = await apiClient('/Notification/GetNotifications');
        const rows = Array.isArray(data) ? data : [];

        const mapped = rows
          .filter(n => n && (n.type != null || n.senderId != null))
          .map((n, index) => {
            const sentAt = n.sentAt ? new Date(n.sentAt) : null;
            return {
              id: n.id != null ? String(n.id) : `n-${index}`,
              notificationId: n.id ?? null,
              taskId: n.taskId ?? null,
              senderId: n.senderId ?? null,
              senderName: String(n.senderName || '').trim() || 'Group Member',
              taskTitle: String(n.taskTitle || '').trim() || 'Task Notification',
              groupId: n.groupId ?? null,
              groupName: n.groupName || '',
              isGroupTask: Boolean(n.isGroupTask || n.groupId != null),
              message: String(n.message || '').trim() || 'You have a new notification.',
              kind: kindOf(n.type),
              isRead: n.isRead === true,
              sentAt,
            };
          });

        setNotifications(mapped);
        setErrorMsg('');
      } catch (error) {
        if (error?.isSessionExpired) {
          goToLogin(navigation);
          return;
        }
        // FIXED: keep whatever is already on screen. The old code wiped
        // the list here, so one network hiccup emptied the inbox.
        if (!silent) {
          setErrorMsg('Could not load notifications. Check your connection and retry.');
        }
      } finally {
        setInitialLoading(false);
        setRefreshing(false);
      }
    },
    [navigation],
  );

  // Refresh on focus + silently every 15s while the screen is open.
  useFocusEffect(
    useCallback(() => {
      fetchNotifications();
      const timer = setInterval(
        () => fetchNotifications({ silent: true }),
        15000,
      );
      return () => clearInterval(timer);
    }, [fetchNotifications]),
  );

  // -------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------
  const markAsRead = useCallback(async notificationId => {
    if (notificationId == null) return;
    setNotifications(prev =>
      prev.map(item =>
        item.notificationId === notificationId ? { ...item, isRead: true } : item,
      ),
    );
    try {
      await apiClient(`/Notification/${notificationId}/read`, { method: 'PUT' });
    } catch {
      // Optimistic UI already applied; next refresh resyncs if it failed.
    }
  }, []);

  const markAllAsRead = useCallback(async () => {
    if (unreadCount === 0) return;
    const previous = notifications;
    setNotifications(prev => prev.map(item => ({ ...item, isRead: true })));
    try {
      await apiClient('/Notification/read-all', { method: 'PUT' });
    } catch (error) {
      if (error?.isSessionExpired) {
        goToLogin(navigation);
        return;
      }
      setNotifications(previous);
      setErrorMsg('Could not mark notifications as read. Please retry.');
    }
  }, [notifications, unreadCount, navigation]);

  const deleteOne = useCallback(
    async item => {
      if (item.notificationId == null) return;
      const previous = notifications;
      setNotifications(prev => prev.filter(n => n.id !== item.id));
      try {
        await apiClient(`/Notification/${item.notificationId}`, { method: 'DELETE' });
      } catch (error) {
        if (error?.isSessionExpired) {
          goToLogin(navigation);
          return;
        }
        setNotifications(previous);
        setErrorMsg('Could not delete that notification. Please retry.');
      }
    },
    [notifications, navigation],
  );

  const clearRead = useCallback(() => {
    if (readCount === 0) return;
    Alert.alert(
      'Clear read notifications?',
      `${readCount} read notification${readCount === 1 ? '' : 's'} will be deleted.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: async () => {
            const previous = notifications;
            setNotifications(prev => prev.filter(n => !n.isRead));
            try {
              await apiClient('/Notification/clear-read', { method: 'DELETE' });
            } catch (error) {
              if (error?.isSessionExpired) {
                goToLogin(navigation);
                return;
              }
              setNotifications(previous);
              setErrorMsg('Could not clear notifications. Please retry.');
            }
          },
        },
      ],
    );
  }, [notifications, readCount, navigation]);

  const openNotification = useCallback(
    item => {
      if (!item.isRead) markAsRead(item.notificationId);
      if (!item.taskId) return;

      // "All members have arrived" — the creator's one and only alert for
      // a group arrival task. Take them straight to the arrivals board
      // rather than the task detail, because the question they have is
      // "who is here?", not "what was the task?".
      if (item.kind === 'arrival') {
        navigation.navigate('GroupArrivalScreen', {
          taskId: item.taskId,
          title: item.taskTitle,
        });
        return;
      }

      // FIXED: group tasks open the GROUP overview (backend now sends
      // groupId/groupName). The old screen always opened the personal
      // overview, which is the wrong screen for group tasks.
      if (item.isGroupTask) {
        navigation.navigate('TaskGroupOverviewScreen', {
          task: { id: item.taskId, title: item.taskTitle },
          groupId: item.groupId,
          groupName: item.groupName,
        });
      } else {
        navigation.navigate('TaskOverviewScreen', {
          task: { id: item.taskId, title: item.taskTitle },
        });
      }
    },
    [markAsRead, navigation],
  );

  // -------------------------------------------------------------------
  // Sections
  // -------------------------------------------------------------------
  const sections = useMemo(() => {
    const visible =
      filter === 'unread' ? notifications.filter(n => !n.isRead) : notifications;
    const grouped = { Today: [], Yesterday: [], Earlier: [] };
    visible.forEach(item => grouped[sectionOf(item.sentAt)].push(item));
    return ['Today', 'Yesterday', 'Earlier']
      .map(title => ({ title, data: grouped[title] }))
      .filter(section => section.data.length > 0);
  }, [notifications, filter]);

  // -------------------------------------------------------------------
  // Render pieces
  // -------------------------------------------------------------------
  const renderItem = ({ item }) => {
    const meta = TYPE_META[item.kind] || TYPE_META.default;
    return (
      <TouchableOpacity
        style={[
          styles.card,
          { backgroundColor: colors.card, borderColor: colors.border },
          !item.isRead && { borderLeftWidth: 3, borderLeftColor: meta.color },
        ]}
        onPress={() => openNotification(item)}
        activeOpacity={0.85}
      >
        <View style={styles.cardRow}>
          <View style={[styles.typeIcon, { backgroundColor: `${meta.color}1A` }]}>
            <Icon name={meta.icon} size={19} color={meta.color} />
          </View>

          <View style={styles.cardBody}>
            <View style={styles.titleRow}>
              <Text
                style={[styles.cardTitle, { color: colors.text }]}
                numberOfLines={1}
              >
                {item.taskTitle}
              </Text>
              {!item.isRead ? <View style={styles.unreadDot} /> : null}
            </View>

            <Text
              style={[styles.cardMessage, { color: colors.muted }]}
              numberOfLines={3}
            >
              {item.message}
            </Text>

            <View style={styles.senderRow}>
              <View style={[styles.avatar, { backgroundColor: colors.primarySoft }]}>
                <Text style={[styles.avatarText, { color: colors.primary }]}>
                  {initialsOf(item.senderName)}
                </Text>
              </View>
              <Text style={[styles.senderName, { color: colors.muted }]} numberOfLines={1}>
                {item.senderName}
              </Text>
              {item.isGroupTask && item.groupName ? (
                <Text style={[styles.groupName, { color: colors.muted }]} numberOfLines={1}>
                  • {item.groupName}
                </Text>
              ) : null}
            </View>

            <View style={styles.metaRow}>
              <View style={[styles.typeChip, { backgroundColor: `${meta.color}1A` }]}>
                <Text style={[styles.typeChipText, { color: meta.color }]}>
                  {meta.label}
                </Text>
              </View>
              <Text style={[styles.timeText, { color: colors.muted }]}>
                {relativeTime(item.sentAt)}
              </Text>
              {item.isRead ? (
                <Text style={[styles.readText, { color: colors.muted }]}>Read</Text>
              ) : null}
            </View>
          </View>

          <TouchableOpacity
            style={styles.deleteBtn}
            onPress={() => deleteOne(item)}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            accessibilityLabel="Delete notification"
          >
            <Icon name="trash-outline" size={17} color={colors.muted} />
          </TouchableOpacity>
        </View>
      </TouchableOpacity>
    );
  };

  const emptyState = (
    <View style={styles.emptyWrap}>
      <View style={[styles.emptyIcon, { backgroundColor: colors.primarySoft }]}>
        <Icon
          name={filter === 'unread' ? 'checkmark-done-circle-outline' : 'notifications-off-outline'}
          size={40}
          color={colors.primary}
        />
      </View>
      <Text style={[styles.emptyTitle, { color: colors.text }]}>
        {filter === 'unread' ? "You're all caught up" : 'No notifications yet'}
      </Text>
      <Text style={[styles.emptySub, { color: colors.muted }]}>
        {filter === 'unread'
          ? 'New task created, completed, picked and mention alerts will appear here.'
          : 'When a task is created, assigned, picked, completed or you are mentioned, it will show up here.'}
      </Text>
      <TouchableOpacity
        style={[styles.retryBtn, { backgroundColor: colors.primary }]}
        onPress={() => fetchNotifications({ isRefresh: true })}
        activeOpacity={0.85}
      >
        <Icon name="refresh-outline" size={15} color="#FFFFFF" />
        <Text style={styles.retryBtnText}>REFRESH</Text>
      </TouchableOpacity>
    </View>
  );

  // -------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------
  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle="light-content" backgroundColor={colors.heroBg} />

      {/* ---------- Header ---------- */}
      <View style={[styles.header, { backgroundColor: colors.heroBg }]}>
        <TouchableOpacity
          style={styles.headerBtn}
          onPress={() => navigation.goBack()}
          activeOpacity={0.75}
          accessibilityLabel="Go back"
        >
          <Icon name="arrow-back" size={21} color="#FFFFFF" />
        </TouchableOpacity>

        <View style={styles.headerCenter}>
          <Text style={styles.headerEyebrow}>NOTIFICATIONS</Text>
          <Text style={styles.headerSub}>
            {unreadCount > 0 ? `${unreadCount} unread` : 'All caught up'}
          </Text>
        </View>

        <TouchableOpacity
          style={[styles.headerBtn, unreadCount === 0 && styles.headerBtnDisabled]}
          onPress={markAllAsRead}
          disabled={unreadCount === 0}
          activeOpacity={0.75}
          accessibilityLabel="Mark all as read"
        >
          <Icon name="checkmark-done-outline" size={19} color="#FFFFFF" />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.headerBtn, readCount === 0 && styles.headerBtnDisabled]}
          onPress={clearRead}
          disabled={readCount === 0}
          activeOpacity={0.75}
          accessibilityLabel="Clear read notifications"
        >
          <Icon name="trash-outline" size={18} color="#FCA5A5" />
        </TouchableOpacity>
      </View>

      {/* ---------- Filter ---------- */}
      <View style={styles.filterRow}>
        {[
          { key: 'all', label: `All (${notifications.length})` },
          { key: 'unread', label: `Unread (${unreadCount})` },
        ].map(option => {
          const active = filter === option.key;
          return (
            <TouchableOpacity
              key={option.key}
              style={[
                styles.filterChip,
                {
                  backgroundColor: active ? colors.primary : colors.card,
                  borderColor: active ? colors.primary : colors.border,
                },
              ]}
              onPress={() => setFilter(option.key)}
              activeOpacity={0.85}
            >
              <Text
                style={[
                  styles.filterChipText,
                  { color: active ? '#FFFFFF' : colors.text },
                ]}
              >
                {option.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* ---------- Error banner (list is preserved) ---------- */}
      {errorMsg ? (
        <TouchableOpacity
          style={styles.errorBanner}
          onPress={() => fetchNotifications()}
          activeOpacity={0.85}
        >
          <Icon name="cloud-offline-outline" size={16} color="#991B1B" />
          <Text style={styles.errorText}>{errorMsg}</Text>
          <Text style={styles.errorRetry}>RETRY</Text>
        </TouchableOpacity>
      ) : null}

      {/* ---------- List ---------- */}
      {initialLoading ? (
        <View style={styles.loadingWrap}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={[styles.loadingText, { color: colors.muted }]}>
            Loading notifications…
          </Text>
        </View>
      ) : (
        <SectionList
          sections={sections}
          keyExtractor={item => item.id}
          renderItem={renderItem}
          renderSectionHeader={({ section }) => (
            <Text style={[styles.sectionTitle, { color: colors.muted }]}>
              {section.title.toUpperCase()}
            </Text>
          )}
          ListEmptyComponent={emptyState}
          stickySectionHeadersEnabled={false}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={[
            styles.listContent,
            sections.length === 0 && styles.listContentEmpty,
          ]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => fetchNotifications({ isRefresh: true })}
              tintColor={colors.primary}
            />
          }
        />
      )}

      {/* ---------- Bottom navigation ---------- */}
      <View style={[styles.bottomNav, { backgroundColor: colors.navBg }]}>
        {[
          { name: 'HomeDashboard', icon: 'home-outline', label: 'Home' },
          { name: 'ContactScreen', icon: 'people-outline', label: 'Contacts' },
          { name: 'TimeBasedHistoryScreen', icon: 'time-outline', label: 'History' },
          { name: 'SettingScreen', icon: 'settings-outline', label: 'Settings' },
        ].map(item => (
          <TouchableOpacity
            key={item.name}
            style={styles.navBtn}
            onPress={() => navigation.navigate(item.name)}
            activeOpacity={0.75}
          >
            <Icon name={item.icon} size={22} color="#CBD5E1" />
            <Text style={styles.navLabel}>{item.label}</Text>
          </TouchableOpacity>
        ))}
      </View>
    </SafeAreaView>
  );
};

export default NotificationScreen;

// ---------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------
const styles = StyleSheet.create({
  safeArea: { flex: 1 },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 14,
    gap: 8,
  },
  headerBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  headerBtnDisabled: { opacity: 0.45 },
  headerCenter: { flex: 1, marginLeft: 4 },
  headerEyebrow: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 1.1,
  },
  headerSub: { color: '#BFDBFE', fontSize: 11, fontWeight: '700', marginTop: 2 },

  filterRow: {
    flexDirection: 'row',
    gap: 9,
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 4,
  },
  filterChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  filterChipText: { fontSize: 12, fontWeight: '800' },

  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 10,
    backgroundColor: '#FEE2E2',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  errorText: { flex: 1, color: '#991B1B', fontSize: 12, fontWeight: '600' },
  errorRetry: { color: '#991B1B', fontSize: 11, fontWeight: '800' },

  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  loadingText: { fontSize: 13, fontWeight: '600' },

  listContent: { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 20 },
  listContentEmpty: { flexGrow: 1, justifyContent: 'center' },
  sectionTitle: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1,
    marginTop: 14,
    marginBottom: 9,
  },

  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 13,
    marginBottom: 10,
  },
  cardRow: { flexDirection: 'row', alignItems: 'flex-start' },
  typeIcon: {
    width: 40,
    height: 40,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 11,
  },
  cardBody: { flex: 1 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  cardTitle: { flex: 1, fontSize: 14, fontWeight: '800' },
  unreadDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#2563EB' },
  cardMessage: { fontSize: 12.5, lineHeight: 18, marginTop: 3 },

  senderRow: { flexDirection: 'row', alignItems: 'center', marginTop: 9, gap: 6 },
  avatar: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 9, fontWeight: '800' },
  senderName: { fontSize: 11, fontWeight: '700' },
  groupName: { flex: 1, fontSize: 11, fontWeight: '600' },

  metaRow: { flexDirection: 'row', alignItems: 'center', marginTop: 9, gap: 8 },
  typeChip: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3 },
  typeChipText: { fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  timeText: { fontSize: 11, fontWeight: '600' },
  readText: { fontSize: 11, fontWeight: '600' },

  deleteBtn: { padding: 2, marginLeft: 6 },

  emptyWrap: { alignItems: 'center', paddingHorizontal: 28, paddingVertical: 30 },
  emptyIcon: {
    width: 78,
    height: 78,
    borderRadius: 39,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 15,
  },
  emptyTitle: { fontSize: 16, fontWeight: '800', marginBottom: 6, textAlign: 'center' },
  emptySub: { fontSize: 12.5, lineHeight: 18, textAlign: 'center', marginBottom: 16 },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  retryBtnText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },

  bottomNav: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'center',
    paddingTop: 9,
    paddingBottom: 9,
  },
  navBtn: { alignItems: 'center', minWidth: 58 },
  navLabel: { color: '#CBD5E1', fontSize: 10, fontWeight: '600', marginTop: 3 },
});





















// import { clearSession } from '../../utils/session';
// import React, { useCallback, useState } from 'react';
// import {
//   StatusBar,
//   StyleSheet,
//   Text,
//   TouchableOpacity,
//   View,
//   FlatList,
//   ActivityIndicator,
//   Alert,
//   useWindowDimensions,
//   Platform,
// } from 'react-native';
// import { SafeAreaView } from 'react-native-safe-area-context';

// import Icon from '@react-native-vector-icons/ionicons';
// import AsyncStorage from '@react-native-async-storage/async-storage';
// import { useNavigation, useFocusEffect } from '@react-navigation/native';

// import { BASE_URL } from '../../config/api';
// import { useTheme } from '../../context/ThemeContext';

// const goToLogin = navigation => {
//   clearSession().catch(() => {});
//   navigation.reset({
//     index: 0,
//     routes: [
//       {
//         name: 'AuthStack',
//         state: {
//           routes: [
//             {
//               name: 'Login',
//             },
//           ],
//         },
//       },
//     ],
//   });
// };

// const NotificationScreen = () => {
//   const { isDark, theme } = useTheme();
//   const navigation = useNavigation();
//   const { width: windowWidth } = useWindowDimensions();

//   const [notifications, setNotifications] = useState([]);
//   const [loading, setLoading] = useState(false);

//   const unreadCount = notifications.filter(
//     n => !n.isRead,
//   ).length;

//   const maxContentWidth = Math.min(windowWidth, 600);

//   const getToken = useCallback(async () => {
//     try {
//       const token = await AsyncStorage.getItem('token');

//       if (!token) {
//         Alert.alert(
//           'Session Expired',
//           'Your session has expired. Please login again.',
//           [
//             {
//               text: 'OK',
//               onPress: () => goToLogin(navigation),
//             },
//           ],
//         );

//         return null;
//       }

//       return token;
//     } catch (error) {
//       console.log('Get Token Error:', error);
//       return null;
//     }
//   }, [navigation]);

//   const getNotificationType = notification => {
//     const type = String(notification?.type || '').toLowerCase();

//     if (
//       type.includes('pick') ||
//       type.includes('picked') ||
//       type.includes('claim')
//     ) {
//       return 'pick';
//     }

//     if (
//       type.includes('ignore') ||
//       type.includes('ignored') ||
//       type.includes('reject')
//     ) {
//       return 'ignore';
//     }

//     if (type.includes('mention')) {
//       return 'mention';
//     }

//     if (
//       type.includes('done') ||
//       type.includes('complete')
//     ) {
//       return 'done';
//     }

//     if (type.includes('assign')) return 'assigned';

//     if (type.includes('creat')) {
//       return 'created';
//     }

//     if (type.includes('forward')) {
//       return 'forward';
//     }

//     if (
//       type.includes('time') ||
//       type.includes('reminder') ||
//       type.includes('alarm')
//     ) {
//       return 'time';
//     }

//     if (
//       type.includes('group') ||
//       type.includes('member') ||
//       type.includes('add')
//     ) {
//       return 'group';
//     }

//     return 'default';
//   };

//   const getNotificationIcon = item => {
//     switch (item.type) {
//       case 'pick':
//         return 'checkmark-circle-outline';

//       case 'ignore':
//         return 'close-circle-outline';

//       case 'mention':
//         return 'at-outline';

//       case 'done':
//         return 'checkmark-done-outline';

//       case 'assigned':
//         return 'person-add-outline';

//       case 'created':
//         return 'add-circle-outline';

//       case 'forward':
//         return 'arrow-redo-outline';

//       case 'time':
//         return 'alarm-outline';

//       case 'group':
//         return 'people-outline';

//       default:
//         return 'notifications-outline';
//     }
//   };

//   const getNotificationIconColor = item => {
//     switch (item.type) {
//       case 'pick':
//         return '#4CAF50';

//       case 'ignore':
//         return '#F44336';

//       case 'mention':
//         return '#00BCD4';

//       case 'done':
//         return '#2E7D32';

//       case 'assigned':
//       case 'created':
//         return '#1976D2';

//       case 'forward':
//         return '#F57C00';

//       case 'time':
//         return '#2196F3';

//       case 'group':
//         return '#9C27B0';

//       default:
//         return '#FF9800';
//     }
//   };

//   const getCardBackground = item => {
//     if (item.isRead) {
//       return theme.card || (isDark ? '#1E1E1E' : '#FFFFFF');
//     }

//     switch (item.type) {
//       case 'pick':
//         return isDark ? '#1B2E1E' : '#E8F5E9';

//       case 'ignore':
//         return isDark ? '#321C1C' : '#FFEBEE';

//       case 'mention':
//         return isDark ? '#16282B' : '#E0F7FA';

//       case 'done':
//         return isDark ? '#1B2E1E' : '#E8F5E9';

//       case 'assigned':
//       case 'created':
//         return isDark ? '#1B2635' : '#E3F2FD';

//       case 'forward':
//         return isDark ? '#2E261B' : '#FFF8E1';

//       case 'time':
//         return isDark ? '#1B2635' : '#E3F2FD';

//       case 'group':
//         return isDark ? '#291D31' : '#F3E5F5';

//       default:
//         return isDark ? '#2E261B' : '#FFF8E1';
//     }
//   };

//   const getTextColor = item => {
//     if (item.isRead) {
//       return theme.text || (isDark ? '#F5F5F5' : '#212121');
//     }

//     switch (item.type) {
//       case 'pick':
//         return isDark ? '#A5D6A7' : '#1B5E20';

//       case 'ignore':
//         return isDark ? '#FFCDD2' : '#B71C1C';

//       case 'mention':
//         return isDark ? '#80DEEA' : '#006064';

//       case 'done':
//         return isDark ? '#A5D6A7' : '#1B5E20';

//       case 'assigned':
//       case 'created':
//         return isDark ? '#90CAF9' : '#0D47A1';

//       case 'forward':
//         return isDark ? '#FFE082' : '#795548';

//       case 'time':
//         return isDark ? '#90CAF9' : '#0D47A1';

//       case 'group':
//         return isDark ? '#CE93D8' : '#6A1B9A';

//       default:
//         return isDark ? '#FFE082' : '#795548';
//     }
//   };

//   const fetchNotifications = useCallback(async () => {
//     try {
//       setLoading(true);

//       const token = await getToken();

//       if (!token) {
//         return;
//       }

//       let url = `${BASE_URL}/Notification/GetNotifications`;

//       console.log('Fetching Notifications:', url);

//       let response = await fetch(url, {
//         method: 'GET',
//         headers: {
//           Accept: 'application/json',
//           Authorization: `Bearer ${token}`,
//         },
//       });

//       if (response.status === 404) {
//         url = `${BASE_URL}/Notification`;

//         console.log('Retrying Notifications:', url);

//         response = await fetch(url, {
//           method: 'GET',
//           headers: {
//             Accept: 'application/json',
//             Authorization: `Bearer ${token}`,
//           },
//         });
//       }

//       const text = await response.text();

//       let data = [];

//       try {
//         data = text ? JSON.parse(text) : [];
//       } catch (jsonError) {
//         console.log('Notification JSON Parse Error:', jsonError);
//         console.log('Server Response:', text);

//         throw new Error('Invalid response received from notification server.');
//       }

//       console.log('Notification Response:', data);

//       if (response.status === 401) {
//         await clearSession();

//         Alert.alert('Session Expired', 'Please login again.', [
//           {
//             text: 'OK',
//             onPress: () => goToLogin(navigation),
//           },
//         ]);

//         return;
//       }

//       if (!response.ok) {
//         throw new Error(
//           data?.message ||
//             `Request failed with status ${response.status}`,
//         );
//       }

//       if (!Array.isArray(data)) {
//         console.log('Unexpected notification response:', data);
//         setNotifications([]);
//         return;
//       }

//       const realData = data.filter(notification => {
//         const type = notification?.type;
//         const senderId = notification?.senderId;

//         const hasType =
//           type != null && String(type).trim() !== '';

//         return hasType || senderId != null;
//       });

//       const mappedNotifications = realData.map((notification, index) => {
//         const notificationType = getNotificationType(notification);

//         return {
//           id:
//             notification?.id != null
//               ? notification.id.toString()
//               : `notification-${index}`,

//           notificationId: notification?.id ?? null,

//           taskId: notification?.taskId ?? null,

//           senderId: notification?.senderId ?? null,

//           senderName:
//             notification?.senderName?.trim() || 'Group Member',

//           title:
//             notification?.taskTitle?.trim() ||
//             'Task Notification',

//           message:
//             notification?.message?.trim() ||
//             'You have a new notification.',

//           type: notificationType,

//           backendType: notification?.type || null,

//           isRead: notification?.isRead === true,

//           sentAt: notification?.sentAt || null,

//           time: notification?.sentAt
//             ? new Date(notification.sentAt).toLocaleString()
//             : 'Just now',
//         };
//       });

//       setNotifications(mappedNotifications);
//     } catch (error) {
//       console.log('Fetch Notifications Error:', error);

//       setNotifications([]);

//       Alert.alert(
//         'Error',
//         error?.message || 'Failed to fetch notifications.',
//       );
//     } finally {
//       setLoading(false);
//     }
//   }, [getToken, navigation]);

//   useFocusEffect(
//     useCallback(() => {
//       fetchNotifications();
//     }, [fetchNotifications]),
//   );

//   const markAsRead = async notificationId => {
//     try {
//       const token = await AsyncStorage.getItem('token');

//       if (!token || !notificationId) {
//         return;
//       }

//       const response = await fetch(
//         `${BASE_URL}/Notification/${notificationId}/read`,
//         {
//           method: 'PUT',
//           headers: {
//             Accept: 'application/json',
//             Authorization: `Bearer ${token}`,
//           },
//         },
//       );

//       if (response.status === 401) {
//         await clearSession();

//         Alert.alert('Session Expired', 'Please login again.', [
//           {
//             text: 'OK',
//             onPress: () => goToLogin(navigation),
//           },
//         ]);

//         return;
//       }

//       if (!response.ok) {
//         const text = await response.text();
//         console.log('Mark Read Error:', text);
//         return;
//       }

//       setNotifications(previous =>
//         previous.map(item =>
//           item.notificationId === notificationId
//             ? {
//                 ...item,
//                 isRead: true,
//               }
//             : item,
//         ),
//       );
//     } catch (error) {
//       console.log('Mark Read Error:', error);
//     }
//   };

//   const markAllAsRead = async () => {
//     try {
//       const token = await getToken();

//       if (!token) {
//         return;
//       }

//       const response = await fetch(
//         `${BASE_URL}/Notification/read-all`,
//         {
//           method: 'PUT',
//           headers: {
//             Accept: 'application/json',
//             Authorization: `Bearer ${token}`,
//           },
//         },
//       );

//       const text = await response.text();

//       let data = {};

//       try {
//         data = text ? JSON.parse(text) : {};
//       } catch (parseError) {
//         data = {};
//       }

//       if (!response.ok || !data?.success) {
//         throw new Error(
//           data?.message ||
//             'Failed to mark all notifications as read.',
//         );
//       }

//       setNotifications(previous =>
//         previous.map(item => ({
//           ...item,
//           isRead: true,
//         })),
//       );
//     } catch (error) {
//       console.log('Mark All Read Error:', error);

//       Alert.alert(
//         'Error',
//         error?.message ||
//           'Failed to mark all notifications as read.',
//       );
//     }
//   };

//   const renderItem = ({ item }) => {
//     const textColor = getTextColor(item);
//     const cardBg = getCardBackground(item);
//     const iconColor = getNotificationIconColor(item);

//     return (
//       <TouchableOpacity
//         style={[
//           styles.card,
//           {
//             backgroundColor: cardBg,
//           },
//           !item.isRead && {
//             borderWidth: 1.5,
//             borderColor: iconColor,
//           },
//         ]}
//         activeOpacity={0.85}
//         onPress={() => {
//           if (!item.isRead && item.notificationId) {
//             markAsRead(item.notificationId);
//           }
//           if (item.taskId) navigation.navigate('TaskOverviewScreen', { task: { id: item.taskId, title: item.title } });
//         }}
//       >
//         {/* ==================================================
//             TOP ROW
//         ================================================== */}

//         <View style={styles.row}>
//           {/* ==================================================
//               ICON
//           ================================================== */}

//           <View
//             style={[
//               styles.avatarPlaceholder,
//               {
//                 backgroundColor: iconColor,
//               },
//             ]}
//           >
//             <Icon
//               name={getNotificationIcon(item)}
//               size={23}
//               color="#FFFFFF"
//             />
//           </View>

//           {/* ==================================================
//               TEXT
//           ================================================== */}

//           <View style={styles.textContainer}>
//             <View style={styles.titleRow}>
//               <Text
//                 numberOfLines={2}
//                 style={[
//                   styles.title,
//                   {
//                     color: textColor,
//                   },
//                 ]}
//               >
//                 {item.title}
//               </Text>

//               {!item.isRead && <View style={styles.unreadDot} />}
//             </View>

//             {/* ==================================================
//                 SENDER
//             ================================================== */}

//             {item.senderName ? (
//               <Text
//                 numberOfLines={1}
//                 style={[
//                   styles.sender,
//                   {
//                     color: textColor,
//                   },
//                 ]}
//               >
//                 From: {item.senderName}
//               </Text>
//             ) : null}

//             {/* ==================================================
//                 MESSAGE
//             ================================================== */}

//             {item.message ? (
//               <Text
//                 numberOfLines={4}
//                 style={[
//                   styles.msg,
//                   {
//                     color: textColor,
//                   },
//                 ]}
//               >
//                 {item.message}
//               </Text>
//             ) : null}
//           </View>

//           {/* ==================================================
//               TYPE ICON
//           ================================================== */}

//           <View style={styles.typeIconContainer}>
//             <Icon
//               name={getNotificationIcon(item)}
//               size={21}
//               color={iconColor}
//             />
//           </View>
//         </View>

//         {/* ==================================================
//             DIVIDER
//         ================================================== */}

//         <View
//           style={[
//             styles.divider,
//             {
//               backgroundColor: isDark
//                 ? 'rgba(255, 255, 255, 0.1)'
//                 : 'rgba(0, 0, 0, 0.08)',
//             },
//           ]}
//         />

//         {/* ==================================================
//             BOTTOM ROW
//         ================================================== */}

//         <View style={styles.bottomRow}>
//           <Text
//             numberOfLines={1}
//             style={[
//               styles.time,
//               {
//                 color: theme.text || (isDark ? '#AAA' : '#666'),
//               },
//             ]}
//           >
//             {item.time}
//           </Text>

//           <View
//             style={[
//               styles.typeBadge,
//               {
//                 backgroundColor: item.isRead
//                   ? isDark
//                     ? '#333333'
//                     : '#E0E0E0'
//                   : `${iconColor}20`,
//               },
//             ]}
//           >
//             <Text
//               style={[
//                 styles.typeText,
//                 {
//                   color: item.isRead
//                     ? theme.text || (isDark ? '#DDD' : '#555')
//                     : iconColor,
//                 },
//               ]}
//             >
//               {item.isRead
//                 ? 'READ'
//                 : item.type === 'pick'
//                 ? 'TASK PICKED'
//                 : item.type === 'ignore'
//                 ? 'TASK IGNORED'
//                 : item.type === 'time'
//                 ? 'REMINDER'
//                 : item.type === 'group'
//                 ? 'GROUP'
//                 : 'NEW'}
//             </Text>
//           </View>
//         </View>
//       </TouchableOpacity>
//     );
//   };

//   return (
//     <SafeAreaView
//       style={[
//         styles.container,
//         {
//           backgroundColor:
//             theme.bg || (isDark ? '#121212' : '#F8F9FA'),
//         },
//       ]}
//     >
//       <StatusBar
//         barStyle={isDark ? 'light-content' : 'dark-content'}
//         backgroundColor={
//           theme.bg || (isDark ? '#121212' : '#F8F9FA')
//         }
//       />

//       <View
//         style={[
//           styles.wrapper,
//           {
//             maxWidth: maxContentWidth,
//           },
//         ]}
//       >
//         {/* ======================================================
//             HEADER
//         ====================================================== */}

//         <View style={styles.header}>
//           <TouchableOpacity
//             style={styles.headerButton}
//             onPress={() => navigation.goBack()}
//             hitSlop={{
//               top: 12,
//               bottom: 12,
//               left: 12,
//               right: 12,
//             }}
//             activeOpacity={0.7}
//           >
//             <Icon
//               name="arrow-back"
//               size={22}
//               color={theme.text || (isDark ? '#FFF' : '#000')}
//             />
//           </TouchableOpacity>

//           <View
//             style={[
//               styles.headerBox,
//               {
//                 backgroundColor:
//                   theme.headerBox ||
//                   (isDark ? '#1E1E1E' : '#FFFFFF'),
//               },
//             ]}
//           >
//             <Text
//               style={[
//                 styles.headerText,
//                 {
//                   color: theme.text || (isDark ? '#FFF' : '#000'),
//                 },
//               ]}
//             >
//               NOTIFICATIONS
//             </Text>

//             {unreadCount > 0 ? (
//               <Text
//                 style={[
//                   styles.headerCount,
//                   {
//                     color: isDark ? '#90CAF9' : '#2196F3',
//                   },
//                 ]}
//               >
//                 {unreadCount} unread
//               </Text>
//             ) : null}
//           </View>

//           <TouchableOpacity
//             style={[
//               styles.headerButton,
//               unreadCount === 0 && { opacity: 0.4 },
//             ]}
//             onPress={markAllAsRead}
//             disabled={unreadCount === 0}
//             hitSlop={{
//               top: 12,
//               bottom: 12,
//               left: 12,
//               right: 12,
//             }}
//             activeOpacity={0.7}
//           >
//             <Icon
//               name="checkmark-done-outline"
//               size={22}
//               color={theme.text || (isDark ? '#FFF' : '#000')}
//             />
//           </TouchableOpacity>
//         </View>

//         {/* ======================================================
//             NOTIFICATION LIST
//         ====================================================== */}

//         {loading ? (
//           <View style={styles.loadingContainer}>
//             <ActivityIndicator
//               size="large"
//               color={theme.text || (isDark ? '#FFF' : '#000')}
//             />

//             <Text
//               style={[
//                 styles.loadingText,
//                 {
//                   color:
//                     theme.text || (isDark ? '#FFF' : '#000'),
//                 },
//               ]}
//             >
//               Loading notifications...
//             </Text>
//           </View>
//         ) : (
//           <FlatList
//             data={notifications}
//             renderItem={renderItem}
//             keyExtractor={item => item.id}
//             showsVerticalScrollIndicator={false}
//             contentContainerStyle={[
//               styles.listContent,
//               notifications.length === 0 && styles.emptyList,
//             ]}
//             ListEmptyComponent={
//               <View style={styles.emptyContainer}>
//                 <View
//                   style={[
//                     styles.emptyIconBg,
//                     {
//                       backgroundColor: isDark
//                         ? '#1E1E1E'
//                         : '#EFEFEF',
//                     },
//                   ]}
//                 >
//                   <Icon
//                     name="notifications-off-outline"
//                     size={48}
//                     color={
//                       theme.text ||
//                       (isDark ? '#AAA' : '#666')
//                     }
//                   />
//                 </View>

//                 <Text
//                   style={[
//                     styles.emptyText,
//                     {
//                       color:
//                         theme.text ||
//                         (isDark ? '#FFF' : '#000'),
//                     },
//                   ]}
//                 >
//                   No notifications
//                 </Text>

//                 <Text
//                   style={[
//                     styles.emptySubText,
//                     {
//                       color:
//                         theme.text ||
//                         (isDark ? '#AAA' : '#777'),
//                     },
//                   ]}
//                 >
//                   You don't have any notifications yet.
//                 </Text>
//               </View>
//             }
//           />
//         )}
//       </View>

//       {/* ======================================================
//           BOTTOM NAVIGATION
//       ====================================================== */}

//       <View
//         style={[
//           styles.bottomBarContainer,
//           {
//             backgroundColor:
//               theme.bg || (isDark ? '#121212' : '#F8F9FA'),
//           },
//         ]}
//       >
//         <View
//           style={[
//             styles.bottom,
//             {
//               backgroundColor:
//                 theme.bottomNav ||
//                 (isDark ? '#1E1E1E' : '#2196F3'),
//               maxWidth: maxContentWidth,
//             },
//           ]}
//         >
//           {/* HOME */}

//           <TouchableOpacity
//             style={styles.iconBtn}
//             onPress={() => navigation.navigate('HomeDashboard')}
//             activeOpacity={0.7}
//           >
//             <Icon name="home" size={22} color="#FFFFFF" />
//           </TouchableOpacity>

//           {/* CONTACTS */}

//           <TouchableOpacity
//             style={styles.iconBtn}
//             onPress={() => navigation.navigate('ContactScreen')}
//             activeOpacity={0.7}
//           >
//             <Icon name="people" size={22} color="#FFFFFF" />
//           </TouchableOpacity>

//           {/* HISTORY */}

//           <TouchableOpacity
//             style={styles.iconBtn}
//             onPress={() =>
//               navigation.navigate('HistoryScreen')
//             }
//             activeOpacity={0.7}
//           >
//             <Icon name="time" size={22} color="#FFFFFF" />
//           </TouchableOpacity>

//           {/* SETTINGS */}

//           <TouchableOpacity
//             style={styles.iconBtn}
//             onPress={() => navigation.navigate('SettingScreen')}
//             activeOpacity={0.7}
//           >
//             <Icon name="settings" size={22} color="#FFFFFF" />
//           </TouchableOpacity>
//         </View>
//       </View>
//     </SafeAreaView>
//   );
// };

// export default NotificationScreen;

// const styles = StyleSheet.create({
//   container: {
//     flex: 1,
//   },

//   wrapper: {
//     flex: 1,
//     width: '100%',
//     alignSelf: 'center',
//     paddingHorizontal: 16,
//   },

//   header: {
//     flexDirection: 'row',
//     justifyContent: 'space-between',
//     alignItems: 'center',
//     paddingTop: Platform.OS === 'android' ? 12 : 6,
//     paddingBottom: 12,
//   },

//   headerButton: {
//     width: 44,
//     height: 44,
//     justifyContent: 'center',
//     alignItems: 'center',
//     borderRadius: 22,
//   },

//   headerBox: {
//     paddingHorizontal: 18,
//     paddingVertical: 8,
//     borderRadius: 20,

//     ...Platform.select({
//       ios: {
//         shadowColor: '#000',
//         shadowOffset: {
//           width: 0,
//           height: 2,
//         },
//         shadowOpacity: 0.1,
//         shadowRadius: 4,
//       },

//       android: {
//         elevation: 2,
//       },
//     }),
//   },

//   headerText: {
//     fontWeight: '700',
//     fontSize: 14,
//     letterSpacing: 0.8,
//   },

//   headerCount: {
//     fontSize: 11,
//     fontWeight: '700',
//     letterSpacing: 0.4,
//     marginTop: 2,
//   },

//   listContent: {
//     paddingTop: 8,
//     paddingBottom: 100,
//   },

//   emptyList: {
//     flexGrow: 1,
//     justifyContent: 'center',
//   },

//   card: {
//     borderRadius: 16,
//     padding: 16,
//     marginBottom: 12,

//     ...Platform.select({
//       ios: {
//         shadowColor: '#000',
//         shadowOffset: {
//           width: 0,
//           height: 3,
//         },
//         shadowOpacity: 0.08,
//         shadowRadius: 6,
//       },

//       android: {
//         elevation: 3,
//       },
//     }),
//   },

//   row: {
//     flexDirection: 'row',
//     alignItems: 'flex-start',
//   },

//   avatarPlaceholder: {
//     width: 44,
//     height: 44,
//     borderRadius: 22,
//     justifyContent: 'center',
//     alignItems: 'center',
//     marginRight: 12,
//   },

//   textContainer: {
//     flex: 1,
//     paddingRight: 8,
//   },

//   titleRow: {
//     flexDirection: 'row',
//     alignItems: 'center',
//   },

//   title: {
//     flex: 1,
//     fontSize: 14,
//     fontWeight: '700',
//     lineHeight: 18,
//     letterSpacing: 0.2,
//   },

//   sender: {
//     fontSize: 11,
//     fontWeight: '600',
//     marginTop: 4,
//     opacity: 0.85,
//   },

//   msg: {
//     fontSize: 12,
//     marginTop: 4,
//     lineHeight: 17,
//     opacity: 0.9,
//   },

//   typeIconContainer: {
//     justifyContent: 'center',
//     alignItems: 'center',
//     paddingLeft: 4,
//   },

//   unreadDot: {
//     width: 8,
//     height: 8,
//     borderRadius: 4,
//     backgroundColor: '#2196F3',
//     marginLeft: 6,
//   },

//   divider: {
//     height: 1,
//     marginVertical: 10,
//   },

//   bottomRow: {
//     flexDirection: 'row',
//     justifyContent: 'space-between',
//     alignItems: 'center',
//   },

//   time: {
//     flex: 1,
//     fontSize: 11,
//     opacity: 0.65,
//     marginRight: 8,
//   },

//   typeBadge: {
//     paddingHorizontal: 8,
//     paddingVertical: 4,
//     borderRadius: 8,
//   },

//   typeText: {
//     fontSize: 9,
//     fontWeight: '700',
//     letterSpacing: 0.3,
//   },

//   loadingContainer: {
//     flex: 1,
//     justifyContent: 'center',
//     alignItems: 'center',
//   },

//   loadingText: {
//     marginTop: 12,
//     fontSize: 13,
//     fontWeight: '500',
//   },

//   emptyContainer: {
//     alignItems: 'center',
//     justifyContent: 'center',
//     paddingVertical: 40,
//   },

//   emptyIconBg: {
//     width: 80,
//     height: 80,
//     borderRadius: 40,
//     justifyContent: 'center',
//     alignItems: 'center',
//     marginBottom: 16,
//   },

//   emptyText: {
//     fontSize: 16,
//     fontWeight: '700',
//     marginBottom: 6,
//   },

//   emptySubText: {
//     fontSize: 12,
//     textAlign: 'center',
//     opacity: 0.7,
//   },

//   bottomBarContainer: {
//     position: 'absolute',
//     bottom: 0,
//     left: 0,
//     right: 0,
//     alignItems: 'center',
//     paddingBottom: Platform.OS === 'ios' ? 16 : 10,
//     paddingTop: 6,
//   },

//   bottom: {
//     flexDirection: 'row',
//     justifyContent: 'space-around',
//     alignItems: 'center',
//     width: '92%',
//     height: 56,
//     borderRadius: 28,

//     ...Platform.select({
//       ios: {
//         shadowColor: '#000',
//         shadowOffset: {
//           width: 0,
//           height: 4,
//         },
//         shadowOpacity: 0.2,
//         shadowRadius: 8,
//       },

//       android: {
//         elevation: 6,
//       },
//     }),
//   },

//   iconBtn: {
//     width: 48,
//     height: 48,
//     justifyContent: 'center',
//     alignItems: 'center',
//     borderRadius: 24,
//   },
// });
