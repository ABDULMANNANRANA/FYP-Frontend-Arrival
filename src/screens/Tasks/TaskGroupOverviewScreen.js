

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  RefreshControl,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { WebView } from 'react-native-webview';
import Icon from '@react-native-vector-icons/ionicons';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { BASE_URL } from '../../config/api';
import { useTheme } from '../../context/ThemeContext';
import { useCurrentLocation } from '../../context/LocationContext';
import { buildOsmMapHtml } from '../../services/osmMap';
import {
  distanceToTask,
  formatCoordinates,
  formatDistance,
  taskRadiusMeters,
} from '../../services/location';

// ---------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------
const goToLogin = navigation => {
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

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

/** "2026-08-10" -> "10 Aug 2026" */
const formatDate = value => {
  if (!value) return '—';
  const part = String(value).slice(0, 10);
  const [year, month, day] = part.split('-').map(Number);
  if (!year || !month || !day) return part;
  return `${day} ${MONTHS[month - 1] || month} ${year}`;
};

/** "14:30:00" / "14:30" -> "2:30 PM" */
const formatTime = value => {
  if (!value) return '—';
  const [hRaw, mRaw] = String(value).split(':');
  const h = Number(hRaw);
  const m = Number(mRaw || 0);
  if (!Number.isFinite(h)) return String(value).slice(0, 5);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${suffix}`;
};

const initialsOf = name => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
};

// ---------------------------------------------------------------------
// Small presentational pieces
// ---------------------------------------------------------------------
const SectionTitle = ({ icon, title, colors, right }) => (
  <View style={styles.sectionHeader}>
    <View style={[styles.sectionIcon, { backgroundColor: colors.primarySoft }]}>
      <Icon name={icon} size={15} color={colors.primary} />
    </View>
    <Text style={[styles.sectionTitle, { color: colors.text }]}>{title}</Text>
    {right || null}
  </View>
);

const InfoRow = ({ icon, label, value, colors, last }) => (
  <View style={[styles.infoRow, !last && { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
    <View style={[styles.infoIcon, { backgroundColor: colors.primarySoft }]}>
      <Icon name={icon} size={15} color={colors.primary} />
    </View>
    <View style={styles.infoTextGroup}>
      <Text style={[styles.infoLabel, { color: colors.muted }]}>{label}</Text>
      <Text style={[styles.infoValue, { color: colors.text }]}>{value}</Text>
    </View>
  </View>
);

const Chip = ({ icon, label, bg, fg }) => (
  <View style={[styles.chip, { backgroundColor: bg }]}>
    {icon ? <Icon name={icon} size={11} color={fg} /> : null}
    <Text style={[styles.chipText, { color: fg }]}>{label}</Text>
  </View>
);

// ---------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------
const TaskGroupOverviewScreen = ({ navigation, route }) => {
  const { theme, isDark } = useTheme();
  const { position } = useCurrentLocation();

  const routeTask = route?.params?.task || {};
  const routeGroupName =
    route?.params?.groupName || route?.params?.group?.name || '';

  // Full task: route params first, then refreshed from the detail API.
  const [task, setTask] = useState(routeTask);
  const [detailLoading, setDetailLoading] = useState(Boolean(routeTask?.id));
  const [refreshing, setRefreshing] = useState(false);
  const [currentUserId, setCurrentUserId] = useState(null);
  const [action, setAction] = useState(''); // 'pick' | 'ignore' | 'done' | 'delete' | ''

  // ---- professional palette (respects app theme, sane fallbacks) ----
  const colors = useMemo(
    () => ({
      bg: isDark ? '#0B1220' : '#EEF3F9',
      card: isDark ? '#162032' : '#FFFFFF',
      cardSoft: isDark ? '#1C2A42' : '#F3F7FD',
      text: isDark ? '#F1F5F9' : '#0F172A',
      muted: isDark ? '#94A3B8' : '#64748B',
      border: isDark ? '#263650' : '#E2E8F0',
      primary: '#2563EB',
      primaryDark: '#1D4ED8',
      primarySoft: isDark ? 'rgba(59,130,246,0.16)' : 'rgba(37,99,235,0.10)',
      heroBg: isDark ? '#132747' : '#1E40AF',
      navBg: theme?.bottomNav || (isDark ? '#0F172A' : '#111827'),
      success: '#16A34A',
      successSoft: isDark ? 'rgba(22,163,74,0.16)' : '#DCFCE7',
      warning: '#D97706',
      warningSoft: isDark ? 'rgba(217,119,6,0.16)' : '#FEF3C7',
      danger: '#DC2626',
      dangerSoft: isDark ? 'rgba(220,38,38,0.14)' : '#FEE2E2',
    }),
    [isDark, theme?.bottomNav],
  );

  // -------------------------------------------------------------------
  // Auth helpers
  // -------------------------------------------------------------------
  const getToken = useCallback(async () => {
    try {
      const token = await AsyncStorage.getItem('token');
      if (!token) {
        Alert.alert('Session Expired', 'Please login again.', [
          { text: 'OK', onPress: () => goToLogin(navigation) },
        ]);
        return null;
      }
      return token;
    } catch {
      return null;
    }
  }, [navigation]);

  useEffect(() => {
    AsyncStorage.getItem('userId').then(id => setCurrentUserId(id)).catch(() => {});
  }, []);

  // -------------------------------------------------------------------
  // FIX: load the FULL task (this carries the saved place fields even
  // when the caller only passed a partial task object).
  // -------------------------------------------------------------------
  const loadDetail = useCallback(
    async (isRefresh = false) => {
      const taskId = routeTask?.id;
      if (!taskId) {
        setDetailLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);

      try {
        const token = await AsyncStorage.getItem('token');
        if (!token) return;

        const response = await fetch(`${BASE_URL}/Task/task/${taskId}`, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
          },
        });

        if (response.status === 401) {
          Alert.alert('Session Expired', 'Please login again.', [
            { text: 'OK', onPress: () => goToLogin(navigation) },
          ]);
          return;
        }

        const text = await response.text();
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }

        if (response.ok && data?.success && data?.data) {
          // Route params first (they hold mentions/group context),
          // fresh API detail overrides and completes them.
          setTask(prev => ({ ...prev, ...data.data }));
        }
      } catch {
        // Offline / server down: keep showing what we already have.
      } finally {
        setDetailLoading(false);
        setRefreshing(false);
      }
    },
    [routeTask?.id, navigation],
  );

  useFocusEffect(
    useCallback(() => {
      loadDetail();
    }, [loadDetail]),
  );

  // -------------------------------------------------------------------
  // Derived values
  // -------------------------------------------------------------------
  const latitude = Number(task?.latitude ?? task?.Latitude);
  const longitude = Number(task?.longitude ?? task?.Longitude);
  const hasPlace =
    task?.latitude != null &&
    task?.longitude != null &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    !(latitude === 0 && longitude === 0);

  const radiusMeters = taskRadiusMeters(task);
  const geofenceOn = hasPlace && task?.geofenceEnabled !== false;
  // A task was meant to remind by place, but no coordinates arrived.
  const placeMissing = !hasPlace && task?.geofenceEnabled === true;

  const hasDueTime = /^\d{1,2}:\d{2}/.test(String(task?.dueTime || ''));
  const isTimeBased =
    (task?.isTimeBased === true || String(task?.isTimeBased) === 'true') && hasDueTime;
  const groupName = task?.groupName || routeGroupName || 'Group';
  const isGroupArrival =
    task?.isGroupArrival === true || String(task?.isGroupArrival ?? task?.IsGroupArrival) === 'true';

  const statusText = String(task?.status || 'Pending');
  const isDone =
    statusText.toLowerCase() === 'done' ||
    statusText.toLowerCase() === 'completed' ||
    Boolean(task?.isCompleted);
  const assignedTo = task?.assignedTo ?? task?.AssignedTo ?? null;
  const pickedByMe =
    assignedTo != null &&
    currentUserId != null &&
    String(assignedTo) === String(currentUserId);
  const pickedByOther = assignedTo != null && currentUserId != null && !pickedByMe;
  const picked = assignedTo != null;
  const mentionedByMe = currentUserId != null &&
    (Array.isArray(task?.mentions) ? task.mentions : []).some(mention => {
      const mentionedId = mention?.mentionedUserId ?? mention?.MentionedUserId ??
        mention?.userId ?? mention?.UserId;
      return mentionedId != null && String(mentionedId) === String(currentUserId);
    });
  const taskHasMentions = Array.isArray(task?.mentions) && task.mentions.length > 0;
  const canStartDemoTrip = hasPlace && geofenceOn && !isDone && !isGroupArrival &&
    (taskHasMentions
      ? mentionedByMe && (assignedTo == null || pickedByMe)
      : pickedByMe);
  const demoCanCompleteTask = pickedByMe || (mentionedByMe && assignedTo == null);
  const statusChip = isDone
    ? { label: 'COMPLETED', bg: colors.successSoft, fg: colors.success, icon: 'checkmark-circle' }
    : pickedByMe
      ? { label: 'PICKED BY YOU', bg: colors.primarySoft, fg: colors.primary, icon: 'hand-left' }
      : pickedByOther
        ? { label: `PICKED BY ${String(task?.assignedToName || 'A MEMBER').toUpperCase()}`, bg: colors.warningSoft, fg: colors.warning, icon: 'person' }
        : { label: statusText.toUpperCase(), bg: colors.warningSoft, fg: colors.warning, icon: 'time' };

  const typeChip = hasPlace
    ? { label: 'LOCATION BASED', icon: 'location' }
    : isTimeBased
      ? { label: 'TIME BASED', icon: 'time' }
      : { label: 'NON-TIME BASED', icon: 'calendar' };

  const distanceFromMe = useMemo(
    () => (hasPlace && position ? distanceToTask(position, task) : null),
    [hasPlace, position, task],
  );

  const mapHtml = useMemo(() => {
    if (!hasPlace) return null;
    return buildOsmMapHtml({
      latitude,
      longitude,
      radius: radiusMeters,
      userLatitude: position?.latitude ?? null,
      userLongitude: position?.longitude ?? null,
    });
  }, [hasPlace, latitude, longitude, radiusMeters, position?.latitude, position?.longitude]);

  const mentions = useMemo(() => {
    const raw = Array.isArray(task?.mentions) ? task.mentions : [];
    return raw
      .map(m => m?.mentionedUserName || m?.name || m?.fullName || '')
      .map(s => String(s).trim())
      .filter(Boolean);
  }, [task?.mentions]);

  // -------------------------------------------------------------------
  // External maps
  // -------------------------------------------------------------------
  const openInMaps = useCallback(() => {
    if (!hasPlace) return;
    const url =
      `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}` +
      `#map=17/${latitude}/${longitude}`;
    Linking.openURL(url).catch(() =>
      Alert.alert('Error', 'Could not open the map.'),
    );
  }, [hasPlace, latitude, longitude]);

  const openDirections = useCallback(() => {
    if (!hasPlace) return;
    const url = `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`;
    Linking.openURL(url).catch(() =>
      Alert.alert('Error', 'Could not open directions.'),
    );
  }, [hasPlace, latitude, longitude]);

  // -------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------
  const callAction = useCallback(
    async (actionName, url, method) => {
      if (!task?.id) {
        Alert.alert('Error', 'Task ID is missing.');
        return null;
      }
      setAction(actionName);
      try {
        const token = await getToken();
        if (!token) return null;

        const response = await fetch(url, {
          method,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
          },
        });

        let data = {};
        try {
          data = await response.json();
        } catch {
          data = {};
        }

        if (response.status === 401) {
          Alert.alert('Session Expired', 'Please login again.', [
            { text: 'OK', onPress: () => goToLogin(navigation) },
          ]);
          return null;
        }

        if (!response.ok || data?.success === false) {
          throw new Error(data?.message || 'Request failed. Please try again.');
        }
        return data;
      } catch (error) {
        Alert.alert('Error', error?.message || 'Unable to connect to the server.');
        return null;
      } finally {
        setAction('');
      }
    },
    [task?.id, getToken, navigation],
  );

  const PickTaskByMe = async () => {
    const data = await callAction('pick', `${BASE_URL}/Task/${task.id}/pick`, 'POST');
    if (!data) return;
    setTask(prev => ({
      ...prev,
      assignedTo: data.assignedTo ?? currentUserId,
      assignedToName: data.assignedToName || prev.assignedToName || 'You',
    }));
    if (data.volunteer) {
      Alert.alert(
        'Task Picked Voluntarily',
        `"${task.title || 'Task'}" is now assigned to you.` +
          (data.previousPickerName
            ? ` It has been removed from ${data.previousPickerName}'s picked tasks.`
            : '') +
          ' Group members have been notified.',
      );
      return;
    }
    Alert.alert('Task Picked', `"${task.title || 'Task'}" is now assigned to you. Group members have been notified.`);
  };

  // VOLUNTEER PICK: the task is already picked by someone else, but any
  // member may still take it over voluntarily. Confirm first - the task
  // is REMOVED from the current picker's picked list and assigned to us.
  const VolunteerPickTask = () => {
    const currentPicker = task?.assignedToName || 'A group member';
    Alert.alert(
      'Pick this task voluntarily?',
      `${currentPicker} has already picked this task.\n\nIf you pick it voluntarily, it will be removed from ${currentPicker}'s picked tasks and assigned to you. The group will be notified.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Pick Voluntarily', onPress: () => PickTaskByMe() },
      ],
    );
  };

  const IgnoreTaskByMe = () => {
    Alert.alert(
      'Ignore this task?',
      'The group will be notified that you will not take this task.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Ignore',
          style: 'destructive',
          onPress: async () => {
            const data = await callAction('ignore', `${BASE_URL}/Task/${task.id}/ignore`, 'POST');
            if (data) navigation.goBack();
          },
        },
      ],
    );
  };

  const MarkAsDone = async () => {
    const data = await callAction('done', `${BASE_URL}/Task/${task.id}/done`, 'POST');
    if (!data) return;
    setTask(prev => ({ ...prev, status: 'Done', isCompleted: true }));
    Alert.alert('Completed', `"${task.title || 'Task'}" has been marked as done.`);
  };

  const DeleteTask = () => {
    if (!task?.id) {
      Alert.alert('Error', 'Task ID is missing.');
      return;
    }
    Alert.alert(
      'Delete Task',
      'Are you sure you want to delete this task? This cannot be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            // Backend route is DELETE api/Task/task/{id}
            // (the old `/Task/${id}` URL matched no route and 404'd).
            const data = await callAction('delete', `${BASE_URL}/Task/task/${task.id}`, 'DELETE');
            if (data) {
              Alert.alert('Deleted', 'Task deleted successfully.', [
                { text: 'OK', onPress: () => navigation.goBack() },
              ]);
            }
          },
        },
      ],
    );
  };

  const busy = action !== '';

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
          <Text style={styles.headerEyebrow}>GROUP TASK</Text>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {groupName}
          </Text>
        </View>

        <TouchableOpacity
          style={styles.headerBtn}
          onPress={DeleteTask}
          disabled={busy}
          activeOpacity={0.75}
          accessibilityLabel="Delete task"
        >
          <Icon name="trash-outline" size={19} color="#FCA5A5" />
        </TouchableOpacity>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => loadDetail(true)}
            tintColor={colors.primary}
          />
        }
      >
        {/* ---------- Hero ---------- */}
        <View style={[styles.hero, { backgroundColor: colors.heroBg }]}>
          <Text style={styles.heroTitle}>{task?.title || 'Group Task'}</Text>

          <View style={styles.chipRow}>
            <Chip {...statusChip} />
            <Chip
              icon={typeChip.icon}
              label={typeChip.label}
              bg="rgba(255,255,255,0.16)"
              fg="#FFFFFF"
            />
            {geofenceOn ? (
              <Chip icon="notifications" label="PLACE REMINDER ON" bg="rgba(255,255,255,0.16)" fg="#FFFFFF" />
            ) : null}
          </View>

          <View style={styles.heroMeta}>
            <View style={[styles.avatar, { backgroundColor: 'rgba(255,255,255,0.22)' }]}>
              <Text style={styles.avatarText}>
                {initialsOf(task?.createdByName)}
              </Text>
            </View>
            <View>
              <Text style={styles.heroMetaLabel}>Created by</Text>
              <Text style={styles.heroMetaValue}>
                {task?.createdByName || 'Group member'}
              </Text>
            </View>
            {detailLoading ? (
              <View style={styles.heroLoading}>
                <ActivityIndicator size="small" color="#BFDBFE" />
                <Text style={styles.heroLoadingText}>Loading details…</Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* ---------- Actions ---------- */}
        {!isDone ? (
          isGroupArrival ? (
            <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <SectionTitle icon="people-outline" title="Group Arrival" colors={colors} />
              <Text style={{ color: colors.text, marginBottom: 6, fontWeight: '700' }}>
                {task?.destinationName || task?.DestinationName || task?.destinationAddress || 'Selected destination'}
              </Text>
              <Text style={{ color: colors.muted, marginBottom: 12 }}>
                Arrival radius: {Number(task?.geofenceRadiusMeters ?? task?.GeofenceRadiusMeters) || radiusMeters} m
                {'  ·  '}{Number(task?.arrivedMemberCount || 0)}/{Number(task?.requiredMemberCount || 0)} members arrived
              </Text>
              <TouchableOpacity
                testID="group-task-view-arrivals"
                style={[styles.actionDone, { backgroundColor: colors.primary }]}
                onPress={() => navigation.navigate('GroupArrivalScreen', { taskId: Number(task.id), title: task.title })}
                activeOpacity={0.85}
              >
                <Icon name="navigate-circle-outline" size={19} color="#FFFFFF" />
                <Text style={styles.actionDoneText}>VIEW ARRIVALS</Text>
              </TouchableOpacity>
            </View>
          ) : (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <SectionTitle icon="flash-outline" title="Actions" colors={colors} />
            <View style={styles.actionRow}>
              <TouchableOpacity
                testID="group-task-pick"
                style={[
                  styles.actionPrimary,
                  {
                    backgroundColor: pickedByMe
                      ? colors.cardSoft
                      : pickedByOther
                        ? colors.warning
                        : colors.primary,
                  },
                  (busy || pickedByMe) && styles.disabled,
                ]}
                onPress={pickedByOther ? VolunteerPickTask : PickTaskByMe}
                disabled={busy || pickedByMe}
                activeOpacity={0.85}
              >
                {action === 'pick' ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <Icon
                      name={pickedByMe ? 'checkmark-circle' : 'hand-left-outline'}
                      size={18}
                      color={pickedByMe ? colors.primary : '#FFFFFF'}
                    />
                    <Text style={[styles.actionPrimaryText, pickedByMe && { color: colors.primary }]}>
                      {pickedByMe ? 'PICKED BY YOU' : pickedByOther ? 'PICK VOLUNTARILY' : 'PICK TASK'}
                    </Text>
                  </>
                )}
              </TouchableOpacity>

              {!picked ? (
                <TouchableOpacity
                  testID="group-task-ignore"
                  style={[styles.actionSecondary, { borderColor: colors.border, backgroundColor: colors.card }]}
                  onPress={IgnoreTaskByMe}
                  disabled={busy}
                  activeOpacity={0.85}
                >
                  {action === 'ignore' ? (
                    <ActivityIndicator size="small" color={colors.muted} />
                  ) : (
                    <>
                      <Icon name="close-circle-outline" size={18} color={colors.muted} />
                      <Text style={[styles.actionSecondaryText, { color: colors.text }]}>IGNORE</Text>
                    </>
                  )}
                </TouchableOpacity>
              ) : null}
            </View>

            {pickedByMe ? (
              <TouchableOpacity
                testID="group-task-done"
                style={[styles.actionDone, { backgroundColor: colors.success }]}
                onPress={MarkAsDone}
                disabled={busy}
                activeOpacity={0.85}
              >
                {action === 'done' ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <>
                    <Icon name="checkmark-done-circle-outline" size={19} color="#FFFFFF" />
                    <Text style={styles.actionDoneText}>MARK AS DONE</Text>
                  </>
                )}
              </TouchableOpacity>
            ) : null}

            {pickedByOther ? (
              <Text style={[styles.actionHint, { color: colors.muted }]}>
                {task?.assignedToName || 'A group member'} has already picked this task. You can
                still pick it voluntarily - it will be removed from their picked tasks and
                assigned to you. The group will be notified.
              </Text>
            ) : null}
          </View>
          )
        ) : (
          <View style={[styles.doneBanner, { backgroundColor: colors.successSoft }]}>
            <Icon name="checkmark-circle" size={20} color={colors.success} />
            <Text style={[styles.doneBannerText, { color: colors.success }]}>
              This task has been completed.
            </Text>
          </View>
        )}

        {/* ---------- Location (THE FIX) ---------- */}
        {hasPlace ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <SectionTitle
              icon="location"
              title="Saved Place"
              colors={colors}
              right={
                <Chip
                  icon={geofenceOn ? 'notifications' : 'notifications-off'}
                  label={geofenceOn ? 'REMINDER ON' : 'REMINDER OFF'}
                  bg={geofenceOn ? colors.successSoft : colors.dangerSoft}
                  fg={geofenceOn ? colors.success : colors.danger}
                />
              }
            />

            <TouchableOpacity style={styles.mapWrap} onPress={openInMaps} activeOpacity={0.9}>
              {mapHtml ? (
                <WebView
                  originWhitelist={['*']}
                  source={{ html: mapHtml }}
                  style={styles.map}
                  scrollEnabled={false}
                  javaScriptEnabled
                  domStorageEnabled
                  pointerEvents="none"
                />
              ) : (
                <View style={[styles.mapFallback, { backgroundColor: colors.cardSoft }]}>
                  <Icon name="map-outline" size={30} color={colors.muted} />
                </View>
              )}
              <View style={styles.mapHint}>
                <Icon name="expand-outline" size={11} color="#FFFFFF" />
                <Text style={styles.mapHintText}>TAP TO OPEN MAP</Text>
              </View>
            </TouchableOpacity>

            {distanceFromMe !== null ? (
              <View style={[styles.distancePill, { backgroundColor: colors.primarySoft }]}>
                <Icon name="walk-outline" size={15} color={colors.primary} />
                <Text style={[styles.distanceText, { color: colors.primary }]}>
                  You are {formatDistance(distanceFromMe)} away from this place
                </Text>
              </View>
            ) : null}

            <InfoRow
              icon="pin-outline"
              label="Coordinates"
              value={formatCoordinates(latitude, longitude)}
              colors={colors}
            />
            <InfoRow
              icon="radio-outline"
              label="Alert radius"
              value={`Remind me within ${formatDistance(radiusMeters)}`}
              colors={colors}
            />
            <InfoRow
              icon="notifications-outline"
              label="Place reminder"
              value={
                geofenceOn
                  ? 'Alerts you when you arrive near this place'
                  : 'Arrival alerts are turned off for this task'
              }
              colors={colors}
              last
            />

            <View style={styles.locationButtons}>
              <TouchableOpacity
                style={[styles.locationBtnPrimary, { backgroundColor: colors.primary }]}
                onPress={openDirections}
                activeOpacity={0.85}
              >
                <Icon name="navigate-outline" size={16} color="#FFFFFF" />
                <Text style={styles.locationBtnPrimaryText}>DIRECTIONS</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.locationBtnSecondary, { borderColor: colors.border }]}
                onPress={openInMaps}
                activeOpacity={0.85}
              >
                <Icon name="map-outline" size={16} color={colors.primary} />
                <Text style={[styles.locationBtnSecondaryText, { color: colors.primary }]}>OPEN MAP</Text>
              </TouchableOpacity>
            </View>
            {canStartDemoTrip ? (
              <TouchableOpacity
                accessibilityRole="button"
                testID="start-group-demo-trip"
                style={[styles.demoTripButton, { backgroundColor: colors.primary }]}
                onPress={() => navigation.navigate('LocationDemoTripScreen', {
                  task,
                  demoCanMarkDone: demoCanCompleteTask,
                  autoCompleteOnArrival: demoCanCompleteTask,
                  demoArrivalTitle: 'YOU HAVE ARRIVED',
                })}
                activeOpacity={0.85}
              >
                <Icon name="play-circle-outline" size={19} color="#FFFFFF" />
                <Text style={styles.demoTripButtonText}>START DEMO TRIP</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : placeMissing ? (
          <View style={[styles.card, styles.warningCard, { backgroundColor: colors.warningSoft, borderColor: colors.border }]}>
            <SectionTitle icon="location-outline" title="Saved Place" colors={colors} />
            <Text style={[styles.warningText, { color: colors.text }]}>
              This task was created with a place reminder, but no location
              arrived from the server. Open the task from the dashboard again,
              or re-save its place from Edit Task.
            </Text>
          </View>
        ) : null}

        {/* ---------- Description ---------- */}
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <SectionTitle icon="clipboard-outline" title="Description" colors={colors} />
          <Text style={[styles.description, { color: colors.muted }]}>
            {task?.description || 'No description available for this task.'}
          </Text>
        </View>

        {/* ---------- Schedule & people ---------- */}
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <SectionTitle icon="calendar-outline" title="Schedule & People" colors={colors} />
          <InfoRow
            icon="calendar-outline"
            label="Due date"
            value={formatDate(task?.dueDate)}
            colors={colors}
          />
          {hasDueTime ? (
            <InfoRow
              icon="time-outline"
              label="Due time"
              value={formatTime(task?.dueTime)}
              colors={colors}
            />
          ) : null}
          <InfoRow
            icon="people-outline"
            label="Group"
            value={groupName}
            colors={colors}
          />
          <InfoRow
            icon="person-outline"
            label="Created by"
            value={task?.createdByName || 'Group member'}
            colors={colors}
          />
          <InfoRow
            icon="hand-left-outline"
            label="Picked by"
            value={task?.assignedToName || (picked ? 'A group member' : 'Not picked yet')}
            colors={colors}
            last
          />

          {mentions.length ? (
            <>
              <Text style={[styles.mentionsLabel, { color: colors.muted }]}>MENTIONED</Text>
              <View style={styles.mentionWrap}>
                {mentions.map((name, index) => (
                  <View key={`${name}-${index}`} style={[styles.mentionChip, { backgroundColor: colors.primarySoft }]}>
                    <Icon name="at-outline" size={11} color={colors.primary} />
                    <Text style={[styles.mentionText, { color: colors.primary }]}>{name}</Text>
                  </View>
                ))}
              </View>
            </>
          ) : null}
        </View>

        {/* ---------- Danger zone ---------- */}
        <TouchableOpacity
          style={[styles.deleteBtn, { backgroundColor: colors.dangerSoft }]}
          onPress={DeleteTask}
          disabled={busy}
          activeOpacity={0.85}
        >
          {action === 'delete' ? (
            <ActivityIndicator size="small" color={colors.danger} />
          ) : (
            <>
              <Icon name="trash-outline" size={17} color={colors.danger} />
              <Text style={[styles.deleteText, { color: colors.danger }]}>DELETE TASK</Text>
            </>
          )}
        </TouchableOpacity>

        <View style={{ height: 26 }} />
      </ScrollView>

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

export default TaskGroupOverviewScreen;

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
  },
  headerBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.14)',
  },
  headerCenter: { flex: 1, marginHorizontal: 12 },
  headerEyebrow: {
    color: '#BFDBFE',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.4,
  },
  headerTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginTop: 2 },

  scroll: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },

  hero: {
    borderRadius: 20,
    padding: 18,
    marginBottom: 14,
  },
  heroTitle: {
    color: '#FFFFFF',
    fontSize: 21,
    fontWeight: '800',
    lineHeight: 27,
    marginBottom: 12,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  chipText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.6 },
  heroMeta: { flexDirection: 'row', alignItems: 'center', marginTop: 16, gap: 10 },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
  heroMetaLabel: { color: '#BFDBFE', fontSize: 10, fontWeight: '700', letterSpacing: 0.8 },
  heroMetaValue: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', marginTop: 2 },
  heroLoading: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 'auto' },
  heroLoadingText: { color: '#BFDBFE', fontSize: 11, fontWeight: '600' },

  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    marginBottom: 14,
  },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
  sectionIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 9,
  },
  sectionTitle: { flex: 1, fontSize: 14, fontWeight: '800' },

  actionRow: { flexDirection: 'row', gap: 10 },
  actionPrimary: {
    flex: 1,
    minHeight: 50,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
  },
  actionPrimaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },
  actionSecondary: {
    flex: 1,
    minHeight: 50,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 12,
  },
  actionSecondaryText: { fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },
  actionDone: {
    minHeight: 50,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 10,
  },
  actionDoneText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },
  actionHint: { fontSize: 12, lineHeight: 17, marginTop: 10, textAlign: 'center' },
  disabled: { opacity: 0.75 },

  doneBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
  },
  doneBannerText: { fontSize: 13, fontWeight: '800' },

  mapWrap: {
    height: 215,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#E2E8F0',
    marginBottom: 12,
  },
  map: { flex: 1, backgroundColor: 'transparent' },
  mapFallback: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  mapHint: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(15,23,42,0.68)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  mapHintText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  distancePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 9,
    marginBottom: 6,
  },
  distanceText: { flex: 1, fontSize: 12, fontWeight: '700' },

  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 11,
  },
  infoIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 11,
  },
  infoTextGroup: { flex: 1 },
  infoLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.9,
    textTransform: 'uppercase',
  },
  infoValue: { fontSize: 13, fontWeight: '700', marginTop: 3 },

  locationButtons: { flexDirection: 'row', gap: 10, marginTop: 14 },
  demoTripButton: { minHeight: 50, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 12, paddingHorizontal: 14 },
  demoTripButtonText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },
  locationBtnPrimary: {
    flex: 1,
    minHeight: 46,
    borderRadius: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  locationBtnPrimaryText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800', letterSpacing: 0.4 },
  locationBtnSecondary: {
    flex: 1,
    minHeight: 46,
    borderRadius: 13,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  locationBtnSecondaryText: { fontSize: 12, fontWeight: '800', letterSpacing: 0.4 },

  warningCard: { borderWidth: 1 },
  warningText: { fontSize: 13, lineHeight: 19 },

  description: { fontSize: 14, lineHeight: 21 },

  mentionsLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.9,
    marginTop: 14,
    marginBottom: 8,
  },
  mentionWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  mentionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  mentionText: { fontSize: 11, fontWeight: '700' },

  deleteBtn: {
    minHeight: 50,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 6,
  },
  deleteText: { fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },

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

















































// import React, { useState } from 'react';
// import {
//   SafeAreaView,
//   View,
//   Text,
//   StyleSheet,
//   TouchableOpacity,
//   Alert,
//   ScrollView,
//   ActivityIndicator,
//   StatusBar,
//   Platform,
//   Dimensions,
// } from 'react-native';

// import Icon from '@react-native-vector-icons/ionicons';
// import AsyncStorage from '@react-native-async-storage/async-storage';

// import { BASE_URL } from '../../config/api';
// import { useTheme } from '../../context/ThemeContext';

// const { width } = Dimensions.get('window');

// // ============================================================
// // GO TO LOGIN
// // Same navigation logic used in HomeDashboard
// // ============================================================

// const goToLogin = navigation => {
//   navigation.reset({
//     index: 0,
//     routes: [
//       {
//         name: 'AuthStack',
//         state: {
//           routes: [{ name: 'Login' }],
//         },
//       },
//     ],
//   });
// };

// // ============================================================
// // TASK GROUP OVERVIEW SCREEN
// // ============================================================

// const TaskGroupOverviewScreen = ({ navigation, route }) => {
//   const { theme } = useTheme();

//   const task = route?.params?.task || {};

//   const [picked, setPicked] = useState(
//     task?.isCompleted || false
//   );

//   const [loading, setLoading] = useState(false);

//   // Dynamic Theme Colors with Safe Defaults
//   const isDark = theme?.isDark || false;
//   const bgColor = theme?.bg || (isDark ? '#0F172A' : '#F8FAFC');
//   const cardBg = theme?.card || (isDark ? '#1E293B' : '#FFFFFF');
//   const textColor = theme?.text || (isDark ? '#F1F5F9' : '#0F172A');
//   const subTextColor = isDark ? '#94A3B8' : '#64748B';
//   const borderColor = isDark ? '#334155' : '#E2E8F0';
//   const headerBoxBg = theme?.headerBox || (isDark ? '#334155' : '#F1F5F9');
//   const bottomNavBg = theme?.bottomNav || (isDark ? '#0F172A' : '#1E293B');

//   // ============================================================
//   // GET JWT TOKEN
//   // ============================================================

//   const getToken = async () => {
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
//           ]
//         );

//         return null;
//       }

//       return token;
//     } catch (error) {
//       console.log('Get Token Error:', error);

//       Alert.alert(
//         'Error',
//         'Unable to read your session.'
//       );

//       return null;
//     }
//   };

//   // ============================================================
//   // PICK TASK / MARK TASK AS DONE
//   // ============================================================

//   const PickTaskByMe = async () => {
//     if (picked) {
//       return;
//     }

//     if (!task?.id) {
//       Alert.alert(
//         'Error',
//         'Task ID is missing.'
//       );
//       return;
//     }

//     try {
//       setLoading(true);

//       const token = await getToken();

//       if (!token) {
//         return;
//       }

//       const response = await fetch(
//         `${BASE_URL}/Task/${task.id}/done`,
//         {
//           method: 'POST',

//           headers: {
//             Accept: 'application/json',
//             Authorization: `Bearer ${token}`,
//           },
//         }
//       );

//       let data = {};

//       try {
//         data = await response.json();
//       } catch (error) {
//         data = {};
//       }

//       console.log(
//         'Pick Task Response:',
//         data
//       );

//       // ========================================================
//       // SESSION EXPIRED
//       // ========================================================

//       if (response.status === 401) {
//         Alert.alert(
//           'Session Expired',
//           'Please login again.',
//           [
//             {
//               text: 'OK',
//               onPress: () => goToLogin(navigation),
//             },
//           ]
//         );

//         return;
//       }

//       // ========================================================
//       // CHECK RESPONSE
//       // ========================================================

//       if (!response.ok || !data?.success) {
//         throw new Error(
//           data?.message ||
//           'Failed to pick task'
//         );
//       }

//       // ========================================================
//       // SUCCESS
//       // ========================================================

//       setPicked(true);

//       Alert.alert(
//         '✅ Task Picked!',
//         `"${task.title || 'Task'}" has been picked and marked as done. It will now appear in your history.`,
//         [
//           {
//             text: 'OK',
//             onPress: () => {
//               navigation.goBack();
//             },
//           },
//         ]
//       );

//     } catch (error) {
//       console.log(
//         'Pick Task Error:',
//         error
//       );

//       Alert.alert(
//         'Error',
//         error?.message ||
//           'Unable to connect to the server.'
//       );

//     } finally {
//       setLoading(false);
//     }
//   };

//   // ============================================================
//   // DELETE TASK
//   // ============================================================

//   const DeleteTask = () => {
//     if (!task?.id) {
//       Alert.alert(
//         'Error',
//         'Task ID is missing.'
//       );
//       return;
//     }

//     Alert.alert(
//       'Delete Task',
//       'Are you sure you want to delete this task?',
//       [
//         {
//           text: 'Cancel',
//           style: 'cancel',
//         },

//         {
//           text: 'Delete',
//           style: 'destructive',

//           onPress: async () => {
//             try {
//               setLoading(true);

//               const token = await getToken();

//               if (!token) {
//                 return;
//               }

//               const response = await fetch(
//                 `${BASE_URL}/Task/task/${task.id}`,
//                 {
//                   method: 'DELETE',

//                   headers: {
//                     Accept: 'application/json',
//                     Authorization: `Bearer ${token}`,
//                   },
//                 }
//               );

//               let data = {};

//               try {
//                 data = await response.json();
//               } catch (error) {
//                 data = {};
//               }

//               console.log(
//                 'Delete Task Response:',
//                 data
//               );

//               // ==================================================
//               // SESSION EXPIRED
//               // ==================================================

//               if (response.status === 401) {
//                 Alert.alert(
//                   'Session Expired',
//                   'Please login again.',
//                   [
//                     {
//                       text: 'OK',
//                       onPress: () =>
//                         goToLogin(navigation),
//                     },
//                   ]
//                 );

//                 return;
//               }

//               // ==================================================
//               // CHECK RESPONSE
//               // ==================================================

//               if (
//                 !response.ok ||
//                 !data?.success
//               ) {
//                 throw new Error(
//                   data?.message ||
//                     'Failed to delete task'
//                 );
//               }

//               // ==================================================
//               // SUCCESS
//               // ==================================================

//               Alert.alert(
//                 'Success',
//                 data?.message ||
//                   'Task deleted successfully.',
//                 [
//                   {
//                     text: 'OK',
//                     onPress: () => {
//                       navigation.goBack();
//                     },
//                   },
//                 ]
//               );

//             } catch (error) {
//               console.log(
//                 'Delete Task Error:',
//                 error
//               );

//               Alert.alert(
//                 'Error',
//                 error?.message ||
//                   'Unable to connect to the server.'
//               );

//             } finally {
//               setLoading(false);
//             }
//           },
//         },
//       ]
//     );
//   };

//   // ============================================================
//   // RENDER
//   // ============================================================

//   return (
//     <SafeAreaView style={[styles.container, { backgroundColor: bgColor }]}>
//       <StatusBar
//         barStyle={isDark ? 'light-content' : 'dark-content'}
//         backgroundColor={bgColor}
//       />

//       {/* ======================================================
//           HEADER
//       ====================================================== */}
//       <View style={styles.header}>
//         <TouchableOpacity
//           style={styles.iconTouchable}
//           onPress={() => navigation.goBack()}
//           disabled={loading}
//           hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
//           activeOpacity={0.7}
//         >
//           <Icon name="arrow-back" size={24} color={textColor} />
//         </TouchableOpacity>

//         <View style={[styles.headerBox, { backgroundColor: headerBoxBg }]}>
//           <Text
//             style={[styles.headerText, { color: textColor }]}
//             numberOfLines={1}
//             ellipsizeMode="tail"
//           >
//             {task.groupName || 'Group Task'}
//           </Text>
//         </View>

//         <TouchableOpacity
//           style={styles.iconTouchable}
//           onPress={DeleteTask}
//           disabled={loading}
//           hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
//           activeOpacity={0.7}
//         >
//           <Icon name="trash-outline" size={22} color="#EF4444" />
//         </TouchableOpacity>
//       </View>

//       {/* ======================================================
//           MAIN CONTENT AREA (SCROLLABLE FOR MOBILE FIT)
//       ====================================================== */}
//       <ScrollView
//         style={styles.scrollArea}
//         contentContainerStyle={styles.scrollContent}
//         showsVerticalScrollIndicator={false}
//         bounces={true}
//       >
//         {/* ======================================================
//             TASK CARD
//         ====================================================== */}
//         <View style={[styles.card, { backgroundColor: cardBg, borderColor }]}>
          
//           {/* CARD HEADER / TITLE SECTION */}
//           <View style={styles.cardHeader}>
//             <Text style={[styles.sectionSubtitle, { color: subTextColor }]}>
//               TASK DETAILS
//             </Text>
//             <Text style={[styles.taskTitle, { color: textColor }]}>
//               {task.title || 'NO TITLE'}
//             </Text>
//           </View>

//           <View style={[styles.divider, { backgroundColor: borderColor }]} />

//           {/* DESCRIPTION */}
//           {task.description ? (
//             <View style={styles.descContainer}>
//               <Text style={[styles.fieldLabel, { color: subTextColor }]}>
//                 Description
//               </Text>
//               <Text style={[styles.descText, { color: textColor }]}>
//                 {task.description}
//               </Text>
//             </View>
//           ) : null}

//           {/* ====================================================
//               TASK INFORMATION GRID
//           ==================================================== */}
//           <View style={styles.infoGrid}>
            
//             <View style={styles.infoRow}>
//               <View style={styles.infoLabelGroup}>
//                 <Icon name="person-outline" size={16} color={subTextColor} />
//                 <Text style={[styles.infoLabel, { color: subTextColor }]}>From</Text>
//               </View>
//               <Text style={[styles.infoValue, { color: textColor }]} numberOfLines={1}>
//                 {task.from || task.createdByName || 'Group Member'}
//               </Text>
//             </View>

//             <View style={styles.infoRow}>
//               <View style={styles.infoLabelGroup}>
//                 <Icon name="arrow-forward-circle-outline" size={16} color={subTextColor} />
//                 <Text style={[styles.infoLabel, { color: subTextColor }]}>To</Text>
//               </View>
//               <Text style={[styles.infoValue, { color: textColor }]}>
//                 Me
//               </Text>
//             </View>

//             <View style={styles.infoRow}>
//               <View style={styles.infoLabelGroup}>
//                 <Icon name="calendar-outline" size={16} color={subTextColor} />
//                 <Text style={[styles.infoLabel, { color: subTextColor }]}>Date</Text>
//               </View>
//               <Text style={[styles.infoValue, { color: textColor }]}>
//                 {task.dueDate || 'N/A'}
//               </Text>
//             </View>

//             <View style={styles.infoRow}>
//               <View style={styles.infoLabelGroup}>
//                 <Icon name="time-outline" size={16} color={subTextColor} />
//                 <Text style={[styles.infoLabel, { color: subTextColor }]}>Time</Text>
//               </View>
//               <Text style={[styles.infoValue, { color: textColor }]}>
//                 {task.dueTime || 'N/A'}
//               </Text>
//             </View>

//             <View style={[styles.infoRow, { borderBottomWidth: 0 }]}>
//               <View style={styles.infoLabelGroup}>
//                 <Icon name="information-circle-outline" size={16} color={subTextColor} />
//                 <Text style={[styles.infoLabel, { color: subTextColor }]}>Status</Text>
//               </View>
//               <View style={[
//                 styles.statusBadge, 
//                 { backgroundColor: picked ? 'rgba(34, 197, 94, 0.15)' : 'rgba(245, 158, 11, 0.15)' }
//               ]}>
//                 <View style={[
//                   styles.statusDot, 
//                   { backgroundColor: picked ? '#22C55E' : '#F59E0B' }
//                 ]} />
//                 <Text style={[
//                   styles.statusText, 
//                   { color: picked ? '#15803D' : '#B45309' }
//                 ]}>
//                   {picked ? 'Completed' : 'Pending'}
//                 </Text>
//               </View>
//             </View>

//           </View>
//         </View>

//         {/* ======================================================
//             BUTTONS
//         ====================================================== */}
//         <View style={styles.btnWrap}>
          
//           {/* PICK TASK BUTTON */}
//           <TouchableOpacity
//             style={[
//               styles.mainBtn,
//               picked && styles.pickedBtn,
//               loading && styles.disabledBtn,
//             ]}
//             onPress={PickTaskByMe}
//             disabled={picked || loading}
//             activeOpacity={0.8}
//           >
//             {loading ? (
//               <ActivityIndicator color="#FFFFFF" size="small" />
//             ) : (
//               <View style={styles.btnContent}>
//                 <Text style={styles.mainBtnText}>
//                   {picked ? 'ALREADY PICKED' : 'PICK TASK'}
//                 </Text>
//                 {picked && (
//                   <View style={styles.checkBox}>
//                     <Icon name="checkmark" size={14} color="#15803D" />
//                   </View>
//                 )}
//               </View>
//             )}
//           </TouchableOpacity>

//           {/* IGNORE BUTTON */}
//           <TouchableOpacity
//             style={[
//               styles.secondaryBtn,
//               { borderColor: isDark ? '#475569' : '#CBD5E1' },
//               loading && styles.disabledBtn,
//             ]}
//             onPress={() => navigation.goBack()}
//             disabled={loading}
//             activeOpacity={0.7}
//           >
//             <Text style={[styles.secondaryBtnText, { color: textColor }]}>
//               IGNORE
//             </Text>
//           </TouchableOpacity>

//         </View>
//       </ScrollView>

//       {/* ======================================================
//           BOTTOM NAVIGATION BAR
//       ====================================================== */}
//       <View style={[styles.bottomNavContainer, { backgroundColor: bottomNavBg }]}>
//         <TouchableOpacity
//           style={styles.navTab}
//           onPress={() => navigation.navigate('HomeDashboard')}
//           activeOpacity={0.6}
//         >
//           <Icon name="home-outline" size={22} color="#94A3B8" />
//           <Text style={styles.navLabel}>Home</Text>
//         </TouchableOpacity>

//         <TouchableOpacity
//           style={styles.navTab}
//           onPress={() => navigation.navigate('ContactScreen')}
//           activeOpacity={0.6}
//         >
//           <Icon name="people-outline" size={22} color="#94A3B8" />
//           <Text style={styles.navLabel}>Contacts</Text>
//         </TouchableOpacity>

//         <TouchableOpacity
//           style={styles.navTab}
//           onPress={() => navigation.navigate('TimeBasedHistoryScreen')}
//           activeOpacity={0.6}
//         >
//           <Icon name="time-outline" size={22} color="#94A3B8" />
//           <Text style={styles.navLabel}>History</Text>
//         </TouchableOpacity>

//         <TouchableOpacity
//           style={styles.navTab}
//           onPress={() => navigation.navigate('SettingScreen')}
//           activeOpacity={0.6}
//         >
//           <Icon name="settings-outline" size={22} color="#94A3B8" />
//           <Text style={styles.navLabel}>Settings</Text>
//         </TouchableOpacity>
//       </View>

//     </SafeAreaView>
//   );
// };

// export default TaskGroupOverviewScreen;

// // ============================================================
// // STYLES
// // ============================================================

// const styles = StyleSheet.create({
//   container: {
//     flex: 1,
//   },

//   // HEADER
//   header: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'space-between',
//     paddingHorizontal: 20,
//     paddingTop: Platform.OS === 'android' ? 12 : 8,
//     paddingBottom: 12,
//   },

//   iconTouchable: {
//     width: 40,
//     height: 40,
//     borderRadius: 20,
//     alignItems: 'center',
//     justifyContent: 'center',
//   },

//   headerBox: {
//     maxWidth: width * 0.6,
//     paddingHorizontal: 16,
//     paddingVertical: 8,
//     borderRadius: 20,
//     alignItems: 'center',
//     justifyContent: 'center',
//   },

//   headerText: {
//     fontSize: 15,
//     fontWeight: '700',
//     letterSpacing: 0.5,
//   },

//   // SCROLL CONTENT AREA
//   scrollArea: {
//     flex: 1,
//   },

//   scrollContent: {
//     paddingHorizontal: 20,
//     paddingTop: 12,
//     paddingBottom: 24,
//   },

//   // CARD
//   card: {
//     borderRadius: 20,
//     padding: 20,
//     borderWidth: 1,
//     shadowColor: '#000',
//     shadowOffset: { width: 0, height: 4 },
//     shadowOpacity: 0.05,
//     shadowRadius: 10,
//     elevation: 3,
//   },

//   cardHeader: {
//     marginBottom: 12,
//   },

//   sectionSubtitle: {
//     fontSize: 11,
//     fontWeight: '800',
//     letterSpacing: 1.5,
//     marginBottom: 6,
//     textTransform: 'uppercase',
//   },

//   taskTitle: {
//     fontSize: 20,
//     fontWeight: '800',
//     lineHeight: 26,
//   },

//   divider: {
//     height: 1,
//     width: '100%',
//     marginVertical: 14,
//   },

//   descContainer: {
//     marginBottom: 16,
//   },

//   fieldLabel: {
//     fontSize: 12,
//     fontWeight: '600',
//     marginBottom: 4,
//   },

//   descText: {
//     fontSize: 15,
//     lineHeight: 22,
//     fontWeight: '400',
//   },

//   // INFO GRID
//   infoGrid: {
//     marginTop: 8,
//   },

//   infoRow: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'space-between',
//     paddingVertical: 12,
//     borderBottomWidth: StyleSheet.hairlineWidth,
//     borderBottomColor: 'rgba(148, 163, 184, 0.2)',
//   },

//   infoLabelGroup: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     gap: 8,
//   },

//   infoLabel: {
//     fontSize: 14,
//     fontWeight: '500',
//   },

//   infoValue: {
//     fontSize: 14,
//     fontWeight: '600',
//     maxWidth: '55%',
//     textAlign: 'right',
//   },

//   statusBadge: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     paddingHorizontal: 10,
//     paddingVertical: 4,
//     borderRadius: 12,
//     gap: 6,
//   },

//   statusDot: {
//     width: 6,
//     height: 6,
//     borderRadius: 3,
//   },

//   statusText: {
//     fontSize: 13,
//     fontWeight: '700',
//   },

//   // BUTTONS
//   btnWrap: {
//     marginTop: 28,
//     alignItems: 'center',
//     gap: 12,
//   },

//   mainBtn: {
//     width: '100%',
//     height: 52,
//     backgroundColor: '#2563EB',
//     borderRadius: 16,
//     justifyContent: 'center',
//     alignItems: 'center',
//     shadowColor: '#2563EB',
//     shadowOffset: { width: 0, height: 4 },
//     shadowOpacity: 0.25,
//     shadowRadius: 8,
//     elevation: 4,
//   },

//   pickedBtn: {
//     backgroundColor: '#16A34A',
//     shadowColor: '#16A34A',
//   },

//   disabledBtn: {
//     opacity: 0.65,
//   },

//   btnContent: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'center',
//     gap: 10,
//   },

//   mainBtnText: {
//     color: '#FFFFFF',
//     fontSize: 15,
//     fontWeight: '700',
//     letterSpacing: 0.8,
//   },

//   checkBox: {
//     width: 22,
//     height: 22,
//     backgroundColor: '#FFFFFF',
//     borderRadius: 11,
//     justifyContent: 'center',
//     alignItems: 'center',
//   },

//   secondaryBtn: {
//     width: '100%',
//     height: 50,
//     backgroundColor: 'transparent',
//     borderWidth: 1.5,
//     borderRadius: 16,
//     justifyContent: 'center',
//     alignItems: 'center',
//   },

//   secondaryBtnText: {
//     fontSize: 14,
//     fontWeight: '700',
//     letterSpacing: 0.8,
//   },

//   // BOTTOM NAVIGATION
//   bottomNavContainer: {
//     height: 64,
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'space-around',
//     borderTopWidth: StyleSheet.hairlineWidth,
//     borderTopColor: 'rgba(148, 163, 184, 0.2)',
//     paddingHorizontal: 8,
//   },

//   navTab: {
//     flex: 1,
//     alignItems: 'center',
//     justifyContent: 'center',
//     paddingVertical: 6,
//   },

//   navLabel: {
//     fontSize: 10,
//     fontWeight: '600',
//     color: '#94A3B8',
//     marginTop: 2,
//   },
// });






































// // import React, { useState } from 'react';

// // import {
// //   SafeAreaView,
// //   View,
// //   Text,
// //   StyleSheet,
// //   TouchableOpacity,
// //   Alert,
// // } from 'react-native';

// // import Icon from '@react-native-vector-icons/ionicons';
// // import AsyncStorage from '@react-native-async-storage/async-storage';

// // import { BASE_URL } from '../../config/api';
// // import { useTheme } from '../../context/ThemeContext';


// // // ============================================================
// // // GO TO LOGIN
// // // Same navigation logic used in HomeDashboard
// // // ============================================================

// // const goToLogin = navigation => {
// //   navigation.reset({
// //     index: 0,
// //     routes: [
// //       {
// //         name: 'AuthStack',
// //         state: {
// //           routes: [{ name: 'Login' }],
// //         },
// //       },
// //     ],
// //   });
// // };


// // // ============================================================
// // // TASK GROUP OVERVIEW SCREEN
// // // ============================================================

// // const TaskGroupOverviewScreen = ({ navigation, route }) => {
// //   const { theme } = useTheme();

// //   const task = route?.params?.task || {};

// //   const [picked, setPicked] = useState(
// //     task?.isCompleted || false
// //   );

// //   const [loading, setLoading] = useState(false);


// //   // ============================================================
// //   // GET JWT TOKEN
// //   // ============================================================

// //   const getToken = async () => {
// //     try {
// //       // Same key used by HomeDashboard / LoginScreen
// //       const token = await AsyncStorage.getItem('token');

// //       if (!token) {
// //         Alert.alert(
// //           'Session Expired',
// //           'Your session has expired. Please login again.',
// //           [
// //             {
// //               text: 'OK',
// //               onPress: () => goToLogin(navigation),
// //             },
// //           ]
// //         );

// //         return null;
// //       }

// //       return token;
// //     } catch (error) {
// //       console.log('Get Token Error:', error);

// //       Alert.alert(
// //         'Error',
// //         'Unable to read your session.'
// //       );

// //       return null;
// //     }
// //   };


// //   // ============================================================
// //   // PICK TASK / MARK TASK AS DONE
// //   // ============================================================

// //   const PickTaskByMe = async () => {
// //     if (picked) {
// //       return;
// //     }

// //     if (!task?.id) {
// //       Alert.alert(
// //         'Error',
// //         'Task ID is missing.'
// //       );
// //       return;
// //     }

// //     try {
// //       setLoading(true);

// //       const token = await getToken();

// //       if (!token) {
// //         return;
// //       }

// //       // IMPORTANT:
// //       // HomeDashboard uses:
// //       // POST /Task/{id}/done
// //       //
// //       // NOT:
// //       // /tasks/{id}/done

// //       const response = await fetch(
// //         `${BASE_URL}/Task/${task.id}/done`,
// //         {
// //           method: 'POST',

// //           headers: {
// //             Accept: 'application/json',
// //             Authorization: `Bearer ${token}`,
// //           },
// //         }
// //       );

// //       let data = {};

// //       try {
// //         data = await response.json();
// //       } catch (error) {
// //         data = {};
// //       }

// //       console.log(
// //         'Pick Task Response:',
// //         data
// //       );


// //       // ========================================================
// //       // SESSION EXPIRED
// //       // ========================================================

// //       if (response.status === 401) {
// //         Alert.alert(
// //           'Session Expired',
// //           'Please login again.',
// //           [
// //             {
// //               text: 'OK',
// //               onPress: () => goToLogin(navigation),
// //             },
// //           ]
// //         );

// //         return;
// //       }


// //       // ========================================================
// //       // CHECK RESPONSE
// //       // ========================================================

// //       if (!response.ok || !data?.success) {
// //         throw new Error(
// //           data?.message ||
// //           'Failed to pick task'
// //         );
// //       }


// //       // ========================================================
// //       // SUCCESS
// //       // ========================================================

// //       setPicked(true);

// //       Alert.alert(
// //         '✅ Task Picked!',
// //         `"${task.title || 'Task'}" has been picked and marked as done. It will now appear in your history.`,
// //         [
// //           {
// //             text: 'OK',
// //             onPress: () => {
// //               navigation.goBack();
// //             },
// //           },
// //         ]
// //       );

// //     } catch (error) {
// //       console.log(
// //         'Pick Task Error:',
// //         error
// //       );

// //       Alert.alert(
// //         'Error',
// //         error?.message ||
// //           'Unable to connect to the server.'
// //       );

// //     } finally {
// //       setLoading(false);
// //     }
// //   };


// //   // ============================================================
// //   // DELETE TASK
// //   // ============================================================

// //   const DeleteTask = () => {
// //     if (!task?.id) {
// //       Alert.alert(
// //         'Error',
// //         'Task ID is missing.'
// //       );
// //       return;
// //     }

// //     Alert.alert(
// //       'Delete Task',
// //       'Are you sure you want to delete this task?',
// //       [
// //         {
// //           text: 'Cancel',
// //           style: 'cancel',
// //         },

// //         {
// //           text: 'Delete',
// //           style: 'destructive',

// //           onPress: async () => {
// //             try {
// //               setLoading(true);

// //               const token = await getToken();

// //               if (!token) {
// //                 return;
// //               }

// //               // IMPORTANT:
// //               // HomeDashboard uses:
// //               // DELETE /Task/task/{id}
// //               //
// //               // NOT:
// //               // /tasks/{id}

// //               const response = await fetch(
// //                 `${BASE_URL}/Task/task/${task.id}`,
// //                 {
// //                   method: 'DELETE',

// //                   headers: {
// //                     Accept: 'application/json',
// //                     Authorization: `Bearer ${token}`,
// //                   },
// //                 }
// //               );

// //               let data = {};

// //               try {
// //                 data = await response.json();
// //               } catch (error) {
// //                 data = {};
// //               }

// //               console.log(
// //                 'Delete Task Response:',
// //                 data
// //               );


// //               // ==================================================
// //               // SESSION EXPIRED
// //               // ==================================================

// //               if (response.status === 401) {
// //                 Alert.alert(
// //                   'Session Expired',
// //                   'Please login again.',
// //                   [
// //                     {
// //                       text: 'OK',
// //                       onPress: () =>
// //                         goToLogin(navigation),
// //                     },
// //                   ]
// //                 );

// //                 return;
// //               }


// //               // ==================================================
// //               // CHECK RESPONSE
// //               // ==================================================

// //               if (
// //                 !response.ok ||
// //                 !data?.success
// //               ) {
// //                 throw new Error(
// //                   data?.message ||
// //                     'Failed to delete task'
// //                 );
// //               }


// //               // ==================================================
// //               // SUCCESS
// //               // ==================================================

// //               Alert.alert(
// //                 'Success',
// //                 data?.message ||
// //                   'Task deleted successfully.',
// //                 [
// //                   {
// //                     text: 'OK',
// //                     onPress: () => {
// //                       navigation.goBack();
// //                     },
// //                   },
// //                 ]
// //               );

// //             } catch (error) {
// //               console.log(
// //                 'Delete Task Error:',
// //                 error
// //               );

// //               Alert.alert(
// //                 'Error',
// //                 error?.message ||
// //                   'Unable to connect to the server.'
// //               );

// //             } finally {
// //               setLoading(false);
// //             }
// //           },
// //         },
// //       ]
// //     );
// //   };


// //   // ============================================================
// //   // RENDER
// //   // ============================================================

// //   return (
// //     <SafeAreaView
// //       style={[
// //         styles.container,
// //         {
// //           backgroundColor: theme.bg,
// //         },
// //       ]}
// //     >

// //       {/* ======================================================
// //           HEADER
// //       ====================================================== */}

// //       <View style={styles.header}>

// //         <TouchableOpacity
// //           onPress={() => navigation.goBack()}
// //           disabled={loading}
// //         >
// //           <Icon
// //             name="arrow-back"
// //             size={22}
// //             color={theme.text}
// //           />
// //         </TouchableOpacity>


// //         <View
// //           style={[
// //             styles.headerBox,
// //             {
// //               backgroundColor:
// //                 theme.headerBox,
// //             },
// //           ]}
// //         >
// //           <Text
// //             style={[
// //               styles.headerText,
// //               {
// //                 color: theme.text,
// //               },
// //             ]}
// //           >
// //             {task.groupName ||
// //               'Group Task'}
// //           </Text>
// //         </View>


// //         <TouchableOpacity
// //           onPress={DeleteTask}
// //           disabled={loading}
// //         >
// //           <Icon
// //             name="trash-outline"
// //             size={22}
// //             color="#E52323"
// //           />
// //         </TouchableOpacity>

// //       </View>


// //       {/* ======================================================
// //           TASK CARD
// //       ====================================================== */}

// //       <View
// //         style={[
// //           styles.card,
// //           {
// //             backgroundColor: theme.card,
// //           },
// //         ]}
// //       >

// //         <Text
// //           style={[
// //             styles.descTitle,
// //             {
// //               color: theme.text,
// //             },
// //           ]}
// //         >
// //           DESCRIPTION:
// //         </Text>


// //         {/* TITLE */}

// //         <Text
// //           style={[
// //             styles.desc,
// //             styles.taskTitle,
// //             {
// //               color: theme.text,
// //             },
// //           ]}
// //         >
// //           {task.title || 'NO TITLE'}
// //         </Text>


// //         {/* DESCRIPTION */}

// //         {task.description ? (
// //           <Text
// //             style={[
// //               styles.desc,
// //               {
// //                 color: theme.text,
// //               },
// //             ]}
// //           >
// //             {task.description}
// //           </Text>
// //         ) : null}


// //         {/* ====================================================
// //             TASK INFORMATION
// //         ==================================================== */}

// //         <View style={styles.infoBlock}>

// //           <Text
// //             style={[
// //               styles.info,
// //               {
// //                 color: theme.text,
// //               },
// //             ]}
// //           >
// //             From : {task.from ||
// //               task.createdByName ||
// //               'Group Member'}
// //           </Text>


// //           <Text
// //             style={[
// //               styles.info,
// //               {
// //                 color: theme.text,
// //               },
// //             ]}
// //           >
// //             To : Me
// //           </Text>


// //           <Text
// //             style={[
// //               styles.info,
// //               {
// //                 color: theme.text,
// //               },
// //             ]}
// //           >
// //             DATE : {task.dueDate ||
// //               'N/A'}
// //           </Text>


// //           <Text
// //             style={[
// //               styles.info,
// //               {
// //                 color: theme.text,
// //               },
// //             ]}
// //           >
// //             TIME : {task.dueTime ||
// //               'N/A'}
// //           </Text>


// //           <Text
// //             style={[
// //               styles.info,
// //               {
// //                 color: theme.text,
// //               },
// //             ]}
// //           >
// //             STATUS :{' '}
// //             {picked
// //               ? '✅ Completed'
// //               : '🕐 Pending'}
// //           </Text>

// //         </View>

// //       </View>


// //       {/* ======================================================
// //           BUTTONS
// //       ====================================================== */}

// //       <View style={styles.btnWrap}>

// //         {/* ====================================================
// //             PICK TASK
// //         ==================================================== */}

// //         <TouchableOpacity
// //           style={[
// //             styles.mainBtn,

// //             picked &&
// //               styles.pickedBtn,

// //             loading &&
// //               styles.disabledBtn,
// //           ]}
// //           onPress={PickTaskByMe}
// //           disabled={
// //             picked || loading
// //           }
// //         >

// //           <Text style={styles.btnText}>
// //             {loading
// //               ? 'PROCESSING...'
// //               : picked
// //               ? 'ALREADY PICKED'
// //               : 'PICK TASK'}
// //           </Text>


// //           <View style={styles.checkBox}>

// //             {picked && (
// //               <Icon
// //                 name="checkmark"
// //                 size={14}
// //                 color="#4CAF50"
// //               />
// //             )}

// //           </View>

// //         </TouchableOpacity>


// //         {/* ====================================================
// //             IGNORE
// //         ==================================================== */}

// //         <TouchableOpacity
// //           style={[
// //             styles.secondaryBtn,
// //             loading &&
// //               styles.disabledBtn,
// //           ]}
// //           onPress={() =>
// //             navigation.goBack()
// //           }
// //           disabled={loading}
// //         >
// //           <Text style={styles.btnText}>
// //             IGNORE
// //           </Text>
// //         </TouchableOpacity>

// //       </View>


// //       {/* ======================================================
// //           BOTTOM NAVIGATION
// //       ====================================================== */}

// //       <View
// //         style={[
// //           styles.bottom,
// //           {
// //             backgroundColor:
// //               theme.bottomNav,
// //           },
// //         ]}
// //       >

// //         {/* HOME */}

// //         <TouchableOpacity
// //           style={styles.iconBtn}
// //           onPress={() =>
// //             navigation.navigate(
// //               'HomeDashboard'
// //             )
// //           }
// //         >
// //           <Icon
// //             name="home"
// //             size={24}
// //             color="#fff"
// //           />
// //         </TouchableOpacity>


// //         {/* CONTACTS */}

// //         <TouchableOpacity
// //           style={styles.iconBtn}
// //           onPress={() =>
// //             navigation.navigate(
// //               'ContactScreen'
// //             )
// //           }
// //         >
// //           <Icon
// //             name="people"
// //             size={24}
// //             color="#fff"
// //           />
// //         </TouchableOpacity>


// //         {/* HISTORY */}

// //         <TouchableOpacity
// //           style={styles.iconBtn}
// //           onPress={() =>
// //             navigation.navigate(
// //               'TimeBasedHistoryScreen'
// //             )
// //           }
// //         >
// //           <Icon
// //             name="time"
// //             size={24}
// //             color="#fff"
// //           />
// //         </TouchableOpacity>


// //         {/* SETTINGS */}

// //         <TouchableOpacity
// //           style={styles.iconBtn}
// //           onPress={() =>
// //             navigation.navigate(
// //               'SettingScreen'
// //             )
// //           }
// //         >
// //           <Icon
// //             name="settings"
// //             size={24}
// //             color="#fff"
// //           />
// //         </TouchableOpacity>

// //       </View>

// //     </SafeAreaView>
// //   );
// // };


// // export default TaskGroupOverviewScreen;


// // // ============================================================
// // // STYLES
// // // ============================================================

// // const styles = StyleSheet.create({

// //   container: {
// //     flex: 1,
// //     backgroundColor: '#B7C9DB',
// //     paddingHorizontal: 16,
// //   },


// //   // ==========================================================
// //   // HEADER
// //   // ==========================================================

// //   header: {
// //     flexDirection: 'row',
// //     justifyContent: 'space-between',
// //     alignItems: 'center',
// //     marginTop: 10,
// //   },

// //   headerBox: {
// //     backgroundColor: '#fff',
// //     paddingHorizontal: 18,
// //     paddingVertical: 6,
// //     borderRadius: 10,
// //     elevation: 3,
// //   },

// //   headerText: {
// //     fontWeight: '800',
// //     letterSpacing: 1,
// //   },


// //   // ==========================================================
// //   // CARD
// //   // ==========================================================

// //   card: {
// //     marginTop: 30,
// //     borderRadius: 18,
// //     paddingVertical: 30,
// //     paddingHorizontal: 20,
// //     alignItems: 'center',
// //     elevation: 4,
// //   },

// //   descTitle: {
// //     fontWeight: '800',
// //     letterSpacing: 2,
// //     textDecorationLine: 'underline',
// //     marginBottom: 14,
// //   },

// //   desc: {
// //     letterSpacing: 1,
// //     marginBottom: 8,
// //     textAlign: 'center',
// //   },

// //   taskTitle: {
// //     fontWeight: '800',
// //     fontSize: 17,
// //   },


// //   // ==========================================================
// //   // INFORMATION
// //   // ==========================================================

// //   infoBlock: {
// //     marginTop: 20,
// //     alignSelf: 'flex-start',
// //   },

// //   info: {
// //     fontWeight: '700',
// //     marginBottom: 8,
// //     letterSpacing: 1,
// //   },


// //   // ==========================================================
// //   // BUTTONS
// //   // ==========================================================

// //   btnWrap: {
// //     marginTop: 40,
// //     alignItems: 'center',
// //     gap: 16,
// //   },

// //   mainBtn: {
// //     width: '60%',
// //     backgroundColor: '#000',
// //     paddingVertical: 14,
// //     borderRadius: 30,
// //     flexDirection: 'row',
// //     justifyContent: 'center',
// //     alignItems: 'center',
// //     elevation: 5,
// //   },

// //   pickedBtn: {
// //     backgroundColor: '#4CAF50',
// //   },

// //   disabledBtn: {
// //     opacity: 0.6,
// //   },

// //   checkBox: {
// //     position: 'absolute',
// //     right: 16,
// //     width: 20,
// //     height: 20,
// //     backgroundColor: '#fff',
// //     justifyContent: 'center',
// //     alignItems: 'center',
// //     borderRadius: 4,
// //   },

// //   secondaryBtn: {
// //     width: '60%',
// //     backgroundColor: '#555',
// //     paddingVertical: 14,
// //     borderRadius: 30,
// //     alignItems: 'center',
// //     elevation: 5,
// //   },

// //   btnText: {
// //     color: '#fff',
// //     fontWeight: '800',
// //     letterSpacing: 1,
// //   },


// //   // ==========================================================
// //   // BOTTOM NAVIGATION
// //   // ==========================================================

// //   bottom: {
// //     position: 'absolute',
// //     bottom: 0,
// //     left: 0,
// //     right: 0,
// //     width: '109%',
// //     height: 65,
// //     flexDirection: 'row',
// //     justifyContent: 'space-around',
// //     alignItems: 'center',
// //     paddingHorizontal: 10,
// //     elevation: 10,
// //   },

// //   iconBtn: {
// //     flex: 1,
// //     alignItems: 'center',
// //     justifyContent: 'center',
// //     height: '100%',
// //   },
// // });



















































// import React, { useCallback, useEffect, useMemo, useState } from 'react';
// import {
//   ActivityIndicator,
//   Alert,
//   Linking,
//   RefreshControl,
//   ScrollView,
//   StatusBar,
//   StyleSheet,
//   Text,
//   TouchableOpacity,
//   View,
// } from 'react-native';
// import { SafeAreaView } from 'react-native-safe-area-context';
// import { WebView } from 'react-native-webview';
// import Icon from '@react-native-vector-icons/ionicons';
// import AsyncStorage from '@react-native-async-storage/async-storage';

// import { BASE_URL } from '../../config/api';
// import { useTheme } from '../../context/ThemeContext';
// import { useCurrentLocation } from '../../context/LocationContext';
// import { buildOsmMapHtml } from '../../services/osmMap';
// import {
//   distanceToTask,
//   formatCoordinates,
//   formatDistance,
//   taskRadiusMeters,
// } from '../../services/location';

// // ---------------------------------------------------------------------
// // Helpers
// // ---------------------------------------------------------------------
// const goToLogin = navigation => {
//   navigation.reset({
//     index: 0,
//     routes: [
//       {
//         name: 'AuthStack',
//         state: { routes: [{ name: 'Login' }] },
//       },
//     ],
//   });
// };

// const MONTHS = [
//   'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
//   'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
// ];

// /** "2026-08-10" -> "10 Aug 2026" */
// const formatDate = value => {
//   if (!value) return '—';
//   const part = String(value).slice(0, 10);
//   const [year, month, day] = part.split('-').map(Number);
//   if (!year || !month || !day) return part;
//   return `${day} ${MONTHS[month - 1] || month} ${year}`;
// };

// /** "14:30:00" / "14:30" -> "2:30 PM" */
// const formatTime = value => {
//   if (!value) return '—';
//   const [hRaw, mRaw] = String(value).split(':');
//   const h = Number(hRaw);
//   const m = Number(mRaw || 0);
//   if (!Number.isFinite(h)) return String(value).slice(0, 5);
//   const suffix = h >= 12 ? 'PM' : 'AM';
//   const hour12 = h % 12 === 0 ? 12 : h % 12;
//   return `${hour12}:${String(m).padStart(2, '0')} ${suffix}`;
// };

// const initialsOf = name => {
//   const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
//   if (!parts.length) return '?';
//   return (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
// };

// // ---------------------------------------------------------------------
// // Small presentational pieces
// // ---------------------------------------------------------------------
// const SectionTitle = ({ icon, title, colors, right }) => (
//   <View style={styles.sectionHeader}>
//     <View style={[styles.sectionIcon, { backgroundColor: colors.primarySoft }]}>
//       <Icon name={icon} size={15} color={colors.primary} />
//     </View>
//     <Text style={[styles.sectionTitle, { color: colors.text }]}>{title}</Text>
//     {right || null}
//   </View>
// );

// const InfoRow = ({ icon, label, value, colors, last }) => (
//   <View style={[styles.infoRow, !last && { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth }]}>
//     <View style={[styles.infoIcon, { backgroundColor: colors.primarySoft }]}>
//       <Icon name={icon} size={15} color={colors.primary} />
//     </View>
//     <View style={styles.infoTextGroup}>
//       <Text style={[styles.infoLabel, { color: colors.muted }]}>{label}</Text>
//       <Text style={[styles.infoValue, { color: colors.text }]}>{value}</Text>
//     </View>
//   </View>
// );

// const Chip = ({ icon, label, bg, fg }) => (
//   <View style={[styles.chip, { backgroundColor: bg }]}>
//     {icon ? <Icon name={icon} size={11} color={fg} /> : null}
//     <Text style={[styles.chipText, { color: fg }]}>{label}</Text>
//   </View>
// );

// // ---------------------------------------------------------------------
// // Screen
// // ---------------------------------------------------------------------
// const TaskGroupOverviewScreen = ({ navigation, route }) => {
//   const { theme, isDark } = useTheme();
//   const { position } = useCurrentLocation();

//   const routeTask = route?.params?.task || {};
//   const routeGroupName =
//     route?.params?.groupName || route?.params?.group?.name || '';

//   // Full task: route params first, then refreshed from the detail API.
//   const [task, setTask] = useState(routeTask);
//   const [detailLoading, setDetailLoading] = useState(Boolean(routeTask?.id));
//   const [refreshing, setRefreshing] = useState(false);
//   const [currentUserId, setCurrentUserId] = useState(null);
//   const [action, setAction] = useState(''); // 'pick' | 'ignore' | 'done' | 'delete' | ''

//   // ---- professional palette (respects app theme, sane fallbacks) ----
//   const colors = useMemo(
//     () => ({
//       bg: isDark ? '#0B1220' : '#EEF3F9',
//       card: isDark ? '#162032' : '#FFFFFF',
//       cardSoft: isDark ? '#1C2A42' : '#F3F7FD',
//       text: isDark ? '#F1F5F9' : '#0F172A',
//       muted: isDark ? '#94A3B8' : '#64748B',
//       border: isDark ? '#263650' : '#E2E8F0',
//       primary: '#2563EB',
//       primaryDark: '#1D4ED8',
//       primarySoft: isDark ? 'rgba(59,130,246,0.16)' : 'rgba(37,99,235,0.10)',
//       heroBg: isDark ? '#132747' : '#1E40AF',
//       navBg: theme?.bottomNav || (isDark ? '#0F172A' : '#111827'),
//       success: '#16A34A',
//       successSoft: isDark ? 'rgba(22,163,74,0.16)' : '#DCFCE7',
//       warning: '#D97706',
//       warningSoft: isDark ? 'rgba(217,119,6,0.16)' : '#FEF3C7',
//       danger: '#DC2626',
//       dangerSoft: isDark ? 'rgba(220,38,38,0.14)' : '#FEE2E2',
//     }),
//     [isDark, theme?.bottomNav],
//   );

//   // -------------------------------------------------------------------
//   // Auth helpers
//   // -------------------------------------------------------------------
//   const getToken = useCallback(async () => {
//     try {
//       const token = await AsyncStorage.getItem('token');
//       if (!token) {
//         Alert.alert('Session Expired', 'Please login again.', [
//           { text: 'OK', onPress: () => goToLogin(navigation) },
//         ]);
//         return null;
//       }
//       return token;
//     } catch {
//       return null;
//     }
//   }, [navigation]);

//   useEffect(() => {
//     AsyncStorage.getItem('userId').then(id => setCurrentUserId(id)).catch(() => {});
//   }, []);

//   // -------------------------------------------------------------------
//   // FIX: load the FULL task (this carries the saved place fields even
//   // when the caller only passed a partial task object).
//   // -------------------------------------------------------------------
//   const loadDetail = useCallback(
//     async (isRefresh = false) => {
//       const taskId = routeTask?.id;
//       if (!taskId) {
//         setDetailLoading(false);
//         return;
//       }
//       if (isRefresh) setRefreshing(true);

//       try {
//         const token = await AsyncStorage.getItem('token');
//         if (!token) return;

//         const response = await fetch(`${BASE_URL}/Task/task/${taskId}`, {
//           method: 'GET',
//           headers: {
//             Accept: 'application/json',
//             Authorization: `Bearer ${token}`,
//           },
//         });

//         if (response.status === 401) {
//           Alert.alert('Session Expired', 'Please login again.', [
//             { text: 'OK', onPress: () => goToLogin(navigation) },
//           ]);
//           return;
//         }

//         const text = await response.text();
//         let data = null;
//         try {
//           data = text ? JSON.parse(text) : null;
//         } catch {
//           data = null;
//         }

//         if (response.ok && data?.success && data?.data) {
//           // Route params first (they hold mentions/group context),
//           // fresh API detail overrides and completes them.
//           setTask(prev => ({ ...prev, ...data.data }));
//         }
//       } catch {
//         // Offline / server down: keep showing what we already have.
//       } finally {
//         setDetailLoading(false);
//         setRefreshing(false);
//       }
//     },
//     [routeTask?.id, navigation],
//   );

//   useEffect(() => {
//     loadDetail();
//   }, [loadDetail]);

//   // -------------------------------------------------------------------
//   // Derived values
//   // -------------------------------------------------------------------
//   const latitude = Number(task?.latitude ?? task?.Latitude);
//   const longitude = Number(task?.longitude ?? task?.Longitude);
//   const hasPlace =
//     task?.latitude != null &&
//     task?.longitude != null &&
//     Number.isFinite(latitude) &&
//     Number.isFinite(longitude) &&
//     !(latitude === 0 && longitude === 0);

//   const radiusMeters = taskRadiusMeters(task);
//   const geofenceOn = hasPlace && task?.geofenceEnabled !== false;
//   // A task was meant to remind by place, but no coordinates arrived.
//   const placeMissing = !hasPlace && task?.geofenceEnabled === true;

//   const hasDueTime = /^\d{1,2}:\d{2}/.test(String(task?.dueTime || ''));
//   const isTimeBased =
//     (task?.isTimeBased === true || String(task?.isTimeBased) === 'true') && hasDueTime;
//   const groupName = task?.groupName || routeGroupName || 'Group';

//   const statusText = String(task?.status || 'Pending');
//   const isDone =
//     statusText.toLowerCase() === 'done' ||
//     statusText.toLowerCase() === 'completed' ||
//     Boolean(task?.isCompleted);
//   const assignedTo = task?.assignedTo ?? task?.AssignedTo ?? null;
//   const pickedByMe =
//     assignedTo != null &&
//     currentUserId != null &&
//     String(assignedTo) === String(currentUserId);
//   const pickedByOther = assignedTo != null && currentUserId != null && !pickedByMe;
//   const picked = assignedTo != null;

//   const statusChip = isDone
//     ? { label: 'COMPLETED', bg: colors.successSoft, fg: colors.success, icon: 'checkmark-circle' }
//     : pickedByMe
//       ? { label: 'PICKED BY YOU', bg: colors.primarySoft, fg: colors.primary, icon: 'hand-left' }
//       : pickedByOther
//         ? { label: `PICKED BY ${String(task?.assignedToName || 'A MEMBER').toUpperCase()}`, bg: colors.warningSoft, fg: colors.warning, icon: 'person' }
//         : { label: statusText.toUpperCase(), bg: colors.warningSoft, fg: colors.warning, icon: 'time' };

//   const typeChip = hasPlace
//     ? { label: 'LOCATION BASED', icon: 'location' }
//     : isTimeBased
//       ? { label: 'TIME BASED', icon: 'time' }
//       : { label: 'NON-TIME BASED', icon: 'calendar' };

//   const distanceFromMe = useMemo(
//     () => (hasPlace && position ? distanceToTask(position, task) : null),
//     [hasPlace, position, task],
//   );

//   const mapHtml = useMemo(() => {
//     if (!hasPlace) return null;
//     return buildOsmMapHtml({
//       latitude,
//       longitude,
//       radius: radiusMeters,
//       userLatitude: position?.latitude ?? null,
//       userLongitude: position?.longitude ?? null,
//     });
//   }, [hasPlace, latitude, longitude, radiusMeters, position?.latitude, position?.longitude]);

//   const mentions = useMemo(() => {
//     const raw = Array.isArray(task?.mentions) ? task.mentions : [];
//     return raw
//       .map(m => m?.mentionedUserName || m?.name || m?.fullName || '')
//       .map(s => String(s).trim())
//       .filter(Boolean);
//   }, [task?.mentions]);

//   // -------------------------------------------------------------------
//   // External maps
//   // -------------------------------------------------------------------
//   const openInMaps = useCallback(() => {
//     if (!hasPlace) return;
//     const url =
//       `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}` +
//       `#map=17/${latitude}/${longitude}`;
//     Linking.openURL(url).catch(() =>
//       Alert.alert('Error', 'Could not open the map.'),
//     );
//   }, [hasPlace, latitude, longitude]);

//   const openDirections = useCallback(() => {
//     if (!hasPlace) return;
//     const url = `https://www.google.com/maps/dir/?api=1&destination=${latitude},${longitude}`;
//     Linking.openURL(url).catch(() =>
//       Alert.alert('Error', 'Could not open directions.'),
//     );
//   }, [hasPlace, latitude, longitude]);

//   // -------------------------------------------------------------------
//   // Actions
//   // -------------------------------------------------------------------
//   const callAction = useCallback(
//     async (actionName, url, method) => {
//       if (!task?.id) {
//         Alert.alert('Error', 'Task ID is missing.');
//         return null;
//       }
//       setAction(actionName);
//       try {
//         const token = await getToken();
//         if (!token) return null;

//         const response = await fetch(url, {
//           method,
//           headers: {
//             Accept: 'application/json',
//             Authorization: `Bearer ${token}`,
//           },
//         });

//         let data = {};
//         try {
//           data = await response.json();
//         } catch {
//           data = {};
//         }

//         if (response.status === 401) {
//           Alert.alert('Session Expired', 'Please login again.', [
//             { text: 'OK', onPress: () => goToLogin(navigation) },
//           ]);
//           return null;
//         }

//         if (!response.ok || data?.success === false) {
//           throw new Error(data?.message || 'Request failed. Please try again.');
//         }
//         return data;
//       } catch (error) {
//         Alert.alert('Error', error?.message || 'Unable to connect to the server.');
//         return null;
//       } finally {
//         setAction('');
//       }
//     },
//     [task?.id, getToken, navigation],
//   );

//   const PickTaskByMe = async () => {
//     const data = await callAction('pick', `${BASE_URL}/Task/${task.id}/pick`, 'POST');
//     if (!data) return;
//     setTask(prev => ({
//       ...prev,
//       assignedTo: data.assignedTo ?? currentUserId,
//       assignedToName: data.assignedToName || prev.assignedToName || 'You',
//     }));
//     Alert.alert('Task Picked', `"${task.title || 'Task'}" is now assigned to you. Group members have been notified.`);
//   };

//   const IgnoreTaskByMe = () => {
//     Alert.alert(
//       'Ignore this task?',
//       'The group will be notified that you will not take this task.',
//       [
//         { text: 'Cancel', style: 'cancel' },
//         {
//           text: 'Ignore',
//           style: 'destructive',
//           onPress: async () => {
//             const data = await callAction('ignore', `${BASE_URL}/Task/${task.id}/ignore`, 'POST');
//             if (data) navigation.goBack();
//           },
//         },
//       ],
//     );
//   };

//   const MarkAsDone = async () => {
//     const data = await callAction('done', `${BASE_URL}/Task/${task.id}/done`, 'POST');
//     if (!data) return;
//     setTask(prev => ({ ...prev, status: 'Done', isCompleted: true }));
//     Alert.alert('Completed', `"${task.title || 'Task'}" has been marked as done.`);
//   };

//   const DeleteTask = () => {
//     if (!task?.id) {
//       Alert.alert('Error', 'Task ID is missing.');
//       return;
//     }
//     Alert.alert(
//       'Delete Task',
//       'Are you sure you want to delete this task? This cannot be undone.',
//       [
//         { text: 'Cancel', style: 'cancel' },
//         {
//           text: 'Delete',
//           style: 'destructive',
//           onPress: async () => {
//             // Backend route is DELETE api/Task/task/{id}
//             // (the old `/Task/${id}` URL matched no route and 404'd).
//             const data = await callAction('delete', `${BASE_URL}/Task/task/${task.id}`, 'DELETE');
//             if (data) {
//               Alert.alert('Deleted', 'Task deleted successfully.', [
//                 { text: 'OK', onPress: () => navigation.goBack() },
//               ]);
//             }
//           },
//         },
//       ],
//     );
//   };

//   const busy = action !== '';

//   // -------------------------------------------------------------------
//   // Render
//   // -------------------------------------------------------------------
//   return (
//     <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.bg }]}>
//       <StatusBar barStyle="light-content" backgroundColor={colors.heroBg} />

//       {/* ---------- Header ---------- */}
//       <View style={[styles.header, { backgroundColor: colors.heroBg }]}>
//         <TouchableOpacity
//           style={styles.headerBtn}
//           onPress={() => navigation.goBack()}
//           activeOpacity={0.75}
//           accessibilityLabel="Go back"
//         >
//           <Icon name="arrow-back" size={21} color="#FFFFFF" />
//         </TouchableOpacity>

//         <View style={styles.headerCenter}>
//           <Text style={styles.headerEyebrow}>GROUP TASK</Text>
//           <Text style={styles.headerTitle} numberOfLines={1}>
//             {groupName}
//           </Text>
//         </View>

//         <TouchableOpacity
//           style={styles.headerBtn}
//           onPress={DeleteTask}
//           disabled={busy}
//           activeOpacity={0.75}
//           accessibilityLabel="Delete task"
//         >
//           <Icon name="trash-outline" size={19} color="#FCA5A5" />
//         </TouchableOpacity>
//       </View>

//       <ScrollView
//         showsVerticalScrollIndicator={false}
//         contentContainerStyle={styles.scroll}
//         refreshControl={
//           <RefreshControl
//             refreshing={refreshing}
//             onRefresh={() => loadDetail(true)}
//             tintColor={colors.primary}
//           />
//         }
//       >
//         {/* ---------- Hero ---------- */}
//         <View style={[styles.hero, { backgroundColor: colors.heroBg }]}>
//           <Text style={styles.heroTitle}>{task?.title || 'Group Task'}</Text>

//           <View style={styles.chipRow}>
//             <Chip {...statusChip} />
//             <Chip
//               icon={typeChip.icon}
//               label={typeChip.label}
//               bg="rgba(255,255,255,0.16)"
//               fg="#FFFFFF"
//             />
//             {geofenceOn ? (
//               <Chip icon="notifications" label="PLACE REMINDER ON" bg="rgba(255,255,255,0.16)" fg="#FFFFFF" />
//             ) : null}
//           </View>

//           <View style={styles.heroMeta}>
//             <View style={[styles.avatar, { backgroundColor: 'rgba(255,255,255,0.22)' }]}>
//               <Text style={styles.avatarText}>
//                 {initialsOf(task?.createdByName)}
//               </Text>
//             </View>
//             <View>
//               <Text style={styles.heroMetaLabel}>Created by</Text>
//               <Text style={styles.heroMetaValue}>
//                 {task?.createdByName || 'Group member'}
//               </Text>
//             </View>
//             {detailLoading ? (
//               <View style={styles.heroLoading}>
//                 <ActivityIndicator size="small" color="#BFDBFE" />
//                 <Text style={styles.heroLoadingText}>Loading details…</Text>
//               </View>
//             ) : null}
//           </View>
//         </View>

//         {/* ---------- Actions ---------- */}
//         {!isDone ? (
//           <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
//             <SectionTitle icon="flash-outline" title="Actions" colors={colors} />
//             <View style={styles.actionRow}>
//               <TouchableOpacity
//                 testID="group-task-pick"
//                 style={[
//                   styles.actionPrimary,
//                   { backgroundColor: picked ? colors.cardSoft : colors.primary },
//                   (busy || picked) && styles.disabled,
//                 ]}
//                 onPress={PickTaskByMe}
//                 disabled={busy || picked}
//                 activeOpacity={0.85}
//               >
//                 {action === 'pick' ? (
//                   <ActivityIndicator size="small" color="#FFFFFF" />
//                 ) : (
//                   <>
//                     <Icon
//                       name={picked ? 'checkmark-circle' : 'hand-left-outline'}
//                       size={18}
//                       color={picked ? colors.primary : '#FFFFFF'}
//                     />
//                     <Text style={[styles.actionPrimaryText, picked && { color: colors.primary }]}>
//                       {pickedByMe ? 'PICKED BY YOU' : pickedByOther ? 'ALREADY PICKED' : 'PICK TASK'}
//                     </Text>
//                   </>
//                 )}
//               </TouchableOpacity>

//               {!picked ? (
//                 <TouchableOpacity
//                   testID="group-task-ignore"
//                   style={[styles.actionSecondary, { borderColor: colors.border, backgroundColor: colors.card }]}
//                   onPress={IgnoreTaskByMe}
//                   disabled={busy}
//                   activeOpacity={0.85}
//                 >
//                   {action === 'ignore' ? (
//                     <ActivityIndicator size="small" color={colors.muted} />
//                   ) : (
//                     <>
//                       <Icon name="close-circle-outline" size={18} color={colors.muted} />
//                       <Text style={[styles.actionSecondaryText, { color: colors.text }]}>IGNORE</Text>
//                     </>
//                   )}
//                 </TouchableOpacity>
//               ) : null}
//             </View>

//             {pickedByMe ? (
//               <TouchableOpacity
//                 testID="group-task-done"
//                 style={[styles.actionDone, { backgroundColor: colors.success }]}
//                 onPress={MarkAsDone}
//                 disabled={busy}
//                 activeOpacity={0.85}
//               >
//                 {action === 'done' ? (
//                   <ActivityIndicator size="small" color="#FFFFFF" />
//                 ) : (
//                   <>
//                     <Icon name="checkmark-done-circle-outline" size={19} color="#FFFFFF" />
//                     <Text style={styles.actionDoneText}>MARK AS DONE</Text>
//                   </>
//                 )}
//               </TouchableOpacity>
//             ) : null}

//             {pickedByOther ? (
//               <Text style={[styles.actionHint, { color: colors.muted }]}>
//                 {task?.assignedToName || 'A group member'} has already picked this task.
//               </Text>
//             ) : null}
//           </View>
//         ) : (
//           <View style={[styles.doneBanner, { backgroundColor: colors.successSoft }]}>
//             <Icon name="checkmark-circle" size={20} color={colors.success} />
//             <Text style={[styles.doneBannerText, { color: colors.success }]}>
//               This task has been completed.
//             </Text>
//           </View>
//         )}

//         {/* ---------- Location (THE FIX) ---------- */}
//         {hasPlace ? (
//           <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
//             <SectionTitle
//               icon="location"
//               title="Saved Place"
//               colors={colors}
//               right={
//                 <Chip
//                   icon={geofenceOn ? 'notifications' : 'notifications-off'}
//                   label={geofenceOn ? 'REMINDER ON' : 'REMINDER OFF'}
//                   bg={geofenceOn ? colors.successSoft : colors.dangerSoft}
//                   fg={geofenceOn ? colors.success : colors.danger}
//                 />
//               }
//             />

//             <TouchableOpacity style={styles.mapWrap} onPress={openInMaps} activeOpacity={0.9}>
//               {mapHtml ? (
//                 <WebView
//                   originWhitelist={['*']}
//                   source={{ html: mapHtml }}
//                   style={styles.map}
//                   scrollEnabled={false}
//                   javaScriptEnabled
//                   domStorageEnabled
//                   pointerEvents="none"
//                 />
//               ) : (
//                 <View style={[styles.mapFallback, { backgroundColor: colors.cardSoft }]}>
//                   <Icon name="map-outline" size={30} color={colors.muted} />
//                 </View>
//               )}
//               <View style={styles.mapHint}>
//                 <Icon name="expand-outline" size={11} color="#FFFFFF" />
//                 <Text style={styles.mapHintText}>TAP TO OPEN MAP</Text>
//               </View>
//             </TouchableOpacity>

//             {distanceFromMe !== null ? (
//               <View style={[styles.distancePill, { backgroundColor: colors.primarySoft }]}>
//                 <Icon name="walk-outline" size={15} color={colors.primary} />
//                 <Text style={[styles.distanceText, { color: colors.primary }]}>
//                   You are {formatDistance(distanceFromMe)} away from this place
//                 </Text>
//               </View>
//             ) : null}

//             <InfoRow
//               icon="pin-outline"
//               label="Coordinates"
//               value={formatCoordinates(latitude, longitude)}
//               colors={colors}
//             />
//             <InfoRow
//               icon="radio-outline"
//               label="Alert radius"
//               value={`Remind me within ${formatDistance(radiusMeters)}`}
//               colors={colors}
//             />
//             <InfoRow
//               icon="notifications-outline"
//               label="Place reminder"
//               value={
//                 geofenceOn
//                   ? 'Alerts you when you arrive near this place'
//                   : 'Arrival alerts are turned off for this task'
//               }
//               colors={colors}
//               last
//             />

//             <View style={styles.locationButtons}>
//               <TouchableOpacity
//                 style={[styles.locationBtnPrimary, { backgroundColor: colors.primary }]}
//                 onPress={openDirections}
//                 activeOpacity={0.85}
//               >
//                 <Icon name="navigate-outline" size={16} color="#FFFFFF" />
//                 <Text style={styles.locationBtnPrimaryText}>DIRECTIONS</Text>
//               </TouchableOpacity>
//               <TouchableOpacity
//                 style={[styles.locationBtnSecondary, { borderColor: colors.border }]}
//                 onPress={openInMaps}
//                 activeOpacity={0.85}
//               >
//                 <Icon name="map-outline" size={16} color={colors.primary} />
//                 <Text style={[styles.locationBtnSecondaryText, { color: colors.primary }]}>OPEN MAP</Text>
//               </TouchableOpacity>
//             </View>
//           </View>
//         ) : placeMissing ? (
//           <View style={[styles.card, styles.warningCard, { backgroundColor: colors.warningSoft, borderColor: colors.border }]}>
//             <SectionTitle icon="location-outline" title="Saved Place" colors={colors} />
//             <Text style={[styles.warningText, { color: colors.text }]}>
//               This task was created with a place reminder, but no location
//               arrived from the server. Open the task from the dashboard again,
//               or re-save its place from Edit Task.
//             </Text>
//           </View>
//         ) : null}

//         {/* ---------- Description ---------- */}
//         <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
//           <SectionTitle icon="clipboard-outline" title="Description" colors={colors} />
//           <Text style={[styles.description, { color: colors.muted }]}>
//             {task?.description || 'No description available for this task.'}
//           </Text>
//         </View>

//         {/* ---------- Schedule & people ---------- */}
//         <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
//           <SectionTitle icon="calendar-outline" title="Schedule & People" colors={colors} />
//           <InfoRow
//             icon="calendar-outline"
//             label="Due date"
//             value={formatDate(task?.dueDate)}
//             colors={colors}
//           />
//           {hasDueTime ? (
//             <InfoRow
//               icon="time-outline"
//               label="Due time"
//               value={formatTime(task?.dueTime)}
//               colors={colors}
//             />
//           ) : null}
//           <InfoRow
//             icon="people-outline"
//             label="Group"
//             value={groupName}
//             colors={colors}
//           />
//           <InfoRow
//             icon="person-outline"
//             label="Created by"
//             value={task?.createdByName || 'Group member'}
//             colors={colors}
//           />
//           <InfoRow
//             icon="hand-left-outline"
//             label="Picked by"
//             value={task?.assignedToName || (picked ? 'A group member' : 'Not picked yet')}
//             colors={colors}
//             last
//           />

//           {mentions.length ? (
//             <>
//               <Text style={[styles.mentionsLabel, { color: colors.muted }]}>MENTIONED</Text>
//               <View style={styles.mentionWrap}>
//                 {mentions.map((name, index) => (
//                   <View key={`${name}-${index}`} style={[styles.mentionChip, { backgroundColor: colors.primarySoft }]}>
//                     <Icon name="at-outline" size={11} color={colors.primary} />
//                     <Text style={[styles.mentionText, { color: colors.primary }]}>{name}</Text>
//                   </View>
//                 ))}
//               </View>
//             </>
//           ) : null}
//         </View>

//         {/* ---------- Danger zone ---------- */}
//         <TouchableOpacity
//           style={[styles.deleteBtn, { backgroundColor: colors.dangerSoft }]}
//           onPress={DeleteTask}
//           disabled={busy}
//           activeOpacity={0.85}
//         >
//           {action === 'delete' ? (
//             <ActivityIndicator size="small" color={colors.danger} />
//           ) : (
//             <>
//               <Icon name="trash-outline" size={17} color={colors.danger} />
//               <Text style={[styles.deleteText, { color: colors.danger }]}>DELETE TASK</Text>
//             </>
//           )}
//         </TouchableOpacity>

//         <View style={{ height: 26 }} />
//       </ScrollView>

//       {/* ---------- Bottom navigation ---------- */}
//       <View style={[styles.bottomNav, { backgroundColor: colors.navBg }]}>
//         {[
//           { name: 'HomeDashboard', icon: 'home-outline', label: 'Home' },
//           { name: 'ContactScreen', icon: 'people-outline', label: 'Contacts' },
//           { name: 'TimeBasedHistoryScreen', icon: 'time-outline', label: 'History' },
//           { name: 'SettingScreen', icon: 'settings-outline', label: 'Settings' },
//         ].map(item => (
//           <TouchableOpacity
//             key={item.name}
//             style={styles.navBtn}
//             onPress={() => navigation.navigate(item.name)}
//             activeOpacity={0.75}
//           >
//             <Icon name={item.icon} size={22} color="#CBD5E1" />
//             <Text style={styles.navLabel}>{item.label}</Text>
//           </TouchableOpacity>
//         ))}
//       </View>
//     </SafeAreaView>
//   );
// };

// export default TaskGroupOverviewScreen;

// // ---------------------------------------------------------------------
// // Styles
// // ---------------------------------------------------------------------
// const styles = StyleSheet.create({
//   safeArea: { flex: 1 },

//   header: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     paddingHorizontal: 16,
//     paddingTop: 8,
//     paddingBottom: 14,
//   },
//   headerBtn: {
//     width: 38,
//     height: 38,
//     borderRadius: 19,
//     alignItems: 'center',
//     justifyContent: 'center',
//     backgroundColor: 'rgba(255,255,255,0.14)',
//   },
//   headerCenter: { flex: 1, marginHorizontal: 12 },
//   headerEyebrow: {
//     color: '#BFDBFE',
//     fontSize: 10,
//     fontWeight: '800',
//     letterSpacing: 1.4,
//   },
//   headerTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '800', marginTop: 2 },

//   scroll: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },

//   hero: {
//     borderRadius: 20,
//     padding: 18,
//     marginBottom: 14,
//   },
//   heroTitle: {
//     color: '#FFFFFF',
//     fontSize: 21,
//     fontWeight: '800',
//     lineHeight: 27,
//     marginBottom: 12,
//   },
//   chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
//   chip: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     gap: 5,
//     paddingHorizontal: 10,
//     paddingVertical: 5,
//     borderRadius: 999,
//   },
//   chipText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.6 },
//   heroMeta: { flexDirection: 'row', alignItems: 'center', marginTop: 16, gap: 10 },
//   avatar: {
//     width: 34,
//     height: 34,
//     borderRadius: 17,
//     alignItems: 'center',
//     justifyContent: 'center',
//   },
//   avatarText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800' },
//   heroMetaLabel: { color: '#BFDBFE', fontSize: 10, fontWeight: '700', letterSpacing: 0.8 },
//   heroMetaValue: { color: '#FFFFFF', fontSize: 13, fontWeight: '700', marginTop: 2 },
//   heroLoading: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 'auto' },
//   heroLoadingText: { color: '#BFDBFE', fontSize: 11, fontWeight: '600' },

//   card: {
//     borderRadius: 18,
//     borderWidth: 1,
//     padding: 16,
//     marginBottom: 14,
//   },
//   sectionHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 14 },
//   sectionIcon: {
//     width: 28,
//     height: 28,
//     borderRadius: 9,
//     alignItems: 'center',
//     justifyContent: 'center',
//     marginRight: 9,
//   },
//   sectionTitle: { flex: 1, fontSize: 14, fontWeight: '800' },

//   actionRow: { flexDirection: 'row', gap: 10 },
//   actionPrimary: {
//     flex: 1,
//     minHeight: 50,
//     borderRadius: 14,
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'center',
//     gap: 8,
//     paddingHorizontal: 12,
//   },
//   actionPrimaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },
//   actionSecondary: {
//     flex: 1,
//     minHeight: 50,
//     borderRadius: 14,
//     borderWidth: 1,
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'center',
//     gap: 8,
//     paddingHorizontal: 12,
//   },
//   actionSecondaryText: { fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },
//   actionDone: {
//     minHeight: 50,
//     borderRadius: 14,
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'center',
//     gap: 8,
//     marginTop: 10,
//   },
//   actionDoneText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },
//   actionHint: { fontSize: 12, lineHeight: 17, marginTop: 10, textAlign: 'center' },
//   disabled: { opacity: 0.75 },

//   doneBanner: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     gap: 9,
//     borderRadius: 14,
//     padding: 14,
//     marginBottom: 14,
//   },
//   doneBannerText: { fontSize: 13, fontWeight: '800' },

//   mapWrap: {
//     height: 215,
//     borderRadius: 16,
//     overflow: 'hidden',
//     backgroundColor: '#E2E8F0',
//     marginBottom: 12,
//   },
//   map: { flex: 1, backgroundColor: 'transparent' },
//   mapFallback: { flex: 1, alignItems: 'center', justifyContent: 'center' },
//   mapHint: {
//     position: 'absolute',
//     right: 10,
//     bottom: 10,
//     flexDirection: 'row',
//     alignItems: 'center',
//     gap: 4,
//     backgroundColor: 'rgba(15,23,42,0.68)',
//     paddingHorizontal: 8,
//     paddingVertical: 4,
//     borderRadius: 999,
//   },
//   mapHintText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
//   distancePill: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     gap: 7,
//     borderRadius: 12,
//     paddingHorizontal: 11,
//     paddingVertical: 9,
//     marginBottom: 6,
//   },
//   distanceText: { flex: 1, fontSize: 12, fontWeight: '700' },

//   infoRow: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     paddingVertical: 11,
//   },
//   infoIcon: {
//     width: 30,
//     height: 30,
//     borderRadius: 10,
//     alignItems: 'center',
//     justifyContent: 'center',
//     marginRight: 11,
//   },
//   infoTextGroup: { flex: 1 },
//   infoLabel: {
//     fontSize: 10,
//     fontWeight: '800',
//     letterSpacing: 0.9,
//     textTransform: 'uppercase',
//   },
//   infoValue: { fontSize: 13, fontWeight: '700', marginTop: 3 },

//   locationButtons: { flexDirection: 'row', gap: 10, marginTop: 14 },
//   locationBtnPrimary: {
//     flex: 1,
//     minHeight: 46,
//     borderRadius: 13,
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'center',
//     gap: 7,
//   },
//   locationBtnPrimaryText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800', letterSpacing: 0.4 },
//   locationBtnSecondary: {
//     flex: 1,
//     minHeight: 46,
//     borderRadius: 13,
//     borderWidth: 1,
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'center',
//     gap: 7,
//   },
//   locationBtnSecondaryText: { fontSize: 12, fontWeight: '800', letterSpacing: 0.4 },

//   warningCard: { borderWidth: 1 },
//   warningText: { fontSize: 13, lineHeight: 19 },

//   description: { fontSize: 14, lineHeight: 21 },

//   mentionsLabel: {
//     fontSize: 10,
//     fontWeight: '800',
//     letterSpacing: 0.9,
//     marginTop: 14,
//     marginBottom: 8,
//   },
//   mentionWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
//   mentionChip: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     gap: 4,
//     borderRadius: 999,
//     paddingHorizontal: 9,
//     paddingVertical: 5,
//   },
//   mentionText: { fontSize: 11, fontWeight: '700' },

//   deleteBtn: {
//     minHeight: 50,
//     borderRadius: 14,
//     flexDirection: 'row',
//     alignItems: 'center',
//     justifyContent: 'center',
//     gap: 8,
//     marginBottom: 6,
//   },
//   deleteText: { fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },

//   bottomNav: {
//     flexDirection: 'row',
//     justifyContent: 'space-around',
//     alignItems: 'center',
//     paddingTop: 9,
//     paddingBottom: 9,
//   },
//   navBtn: { alignItems: 'center', minWidth: 58 },
//   navLabel: { color: '#CBD5E1', fontSize: 10, fontWeight: '600', marginTop: 3 },
// });

















































// // import React, { useState } from 'react';
// // import {
// //   SafeAreaView,
// //   View,
// //   Text,
// //   StyleSheet,
// //   TouchableOpacity,
// //   Alert,
// //   ScrollView,
// //   ActivityIndicator,
// //   StatusBar,
// //   Platform,
// //   Dimensions,
// // } from 'react-native';

// // import Icon from '@react-native-vector-icons/ionicons';
// // import AsyncStorage from '@react-native-async-storage/async-storage';

// // import { BASE_URL } from '../../config/api';
// // import { useTheme } from '../../context/ThemeContext';

// // const { width } = Dimensions.get('window');

// // // ============================================================
// // // GO TO LOGIN
// // // Same navigation logic used in HomeDashboard
// // // ============================================================

// // const goToLogin = navigation => {
// //   navigation.reset({
// //     index: 0,
// //     routes: [
// //       {
// //         name: 'AuthStack',
// //         state: {
// //           routes: [{ name: 'Login' }],
// //         },
// //       },
// //     ],
// //   });
// // };

// // // ============================================================
// // // TASK GROUP OVERVIEW SCREEN
// // // ============================================================

// // const TaskGroupOverviewScreen = ({ navigation, route }) => {
// //   const { theme } = useTheme();

// //   const task = route?.params?.task || {};

// //   const [picked, setPicked] = useState(
// //     task?.isCompleted || false
// //   );

// //   const [loading, setLoading] = useState(false);

// //   // Dynamic Theme Colors with Safe Defaults
// //   const isDark = theme?.isDark || false;
// //   const bgColor = theme?.bg || (isDark ? '#0F172A' : '#F8FAFC');
// //   const cardBg = theme?.card || (isDark ? '#1E293B' : '#FFFFFF');
// //   const textColor = theme?.text || (isDark ? '#F1F5F9' : '#0F172A');
// //   const subTextColor = isDark ? '#94A3B8' : '#64748B';
// //   const borderColor = isDark ? '#334155' : '#E2E8F0';
// //   const headerBoxBg = theme?.headerBox || (isDark ? '#334155' : '#F1F5F9');
// //   const bottomNavBg = theme?.bottomNav || (isDark ? '#0F172A' : '#1E293B');

// //   // ============================================================
// //   // GET JWT TOKEN
// //   // ============================================================

// //   const getToken = async () => {
// //     try {
// //       const token = await AsyncStorage.getItem('token');

// //       if (!token) {
// //         Alert.alert(
// //           'Session Expired',
// //           'Your session has expired. Please login again.',
// //           [
// //             {
// //               text: 'OK',
// //               onPress: () => goToLogin(navigation),
// //             },
// //           ]
// //         );

// //         return null;
// //       }

// //       return token;
// //     } catch (error) {
// //       console.log('Get Token Error:', error);

// //       Alert.alert(
// //         'Error',
// //         'Unable to read your session.'
// //       );

// //       return null;
// //     }
// //   };

// //   // ============================================================
// //   // PICK TASK / MARK TASK AS DONE
// //   // ============================================================

// //   const PickTaskByMe = async () => {
// //     if (picked) {
// //       return;
// //     }

// //     if (!task?.id) {
// //       Alert.alert(
// //         'Error',
// //         'Task ID is missing.'
// //       );
// //       return;
// //     }

// //     try {
// //       setLoading(true);

// //       const token = await getToken();

// //       if (!token) {
// //         return;
// //       }

// //       const response = await fetch(
// //         `${BASE_URL}/Task/${task.id}/done`,
// //         {
// //           method: 'POST',

// //           headers: {
// //             Accept: 'application/json',
// //             Authorization: `Bearer ${token}`,
// //           },
// //         }
// //       );

// //       let data = {};

// //       try {
// //         data = await response.json();
// //       } catch (error) {
// //         data = {};
// //       }

// //       console.log(
// //         'Pick Task Response:',
// //         data
// //       );

// //       // ========================================================
// //       // SESSION EXPIRED
// //       // ========================================================

// //       if (response.status === 401) {
// //         Alert.alert(
// //           'Session Expired',
// //           'Please login again.',
// //           [
// //             {
// //               text: 'OK',
// //               onPress: () => goToLogin(navigation),
// //             },
// //           ]
// //         );

// //         return;
// //       }

// //       // ========================================================
// //       // CHECK RESPONSE
// //       // ========================================================

// //       if (!response.ok || !data?.success) {
// //         throw new Error(
// //           data?.message ||
// //           'Failed to pick task'
// //         );
// //       }

// //       // ========================================================
// //       // SUCCESS
// //       // ========================================================

// //       setPicked(true);

// //       Alert.alert(
// //         '✅ Task Picked!',
// //         `"${task.title || 'Task'}" has been picked and marked as done. It will now appear in your history.`,
// //         [
// //           {
// //             text: 'OK',
// //             onPress: () => {
// //               navigation.goBack();
// //             },
// //           },
// //         ]
// //       );

// //     } catch (error) {
// //       console.log(
// //         'Pick Task Error:',
// //         error
// //       );

// //       Alert.alert(
// //         'Error',
// //         error?.message ||
// //           'Unable to connect to the server.'
// //       );

// //     } finally {
// //       setLoading(false);
// //     }
// //   };

// //   // ============================================================
// //   // DELETE TASK
// //   // ============================================================

// //   const DeleteTask = () => {
// //     if (!task?.id) {
// //       Alert.alert(
// //         'Error',
// //         'Task ID is missing.'
// //       );
// //       return;
// //     }

// //     Alert.alert(
// //       'Delete Task',
// //       'Are you sure you want to delete this task?',
// //       [
// //         {
// //           text: 'Cancel',
// //           style: 'cancel',
// //         },

// //         {
// //           text: 'Delete',
// //           style: 'destructive',

// //           onPress: async () => {
// //             try {
// //               setLoading(true);

// //               const token = await getToken();

// //               if (!token) {
// //                 return;
// //               }

// //               const response = await fetch(
// //                 `${BASE_URL}/Task/task/${task.id}`,
// //                 {
// //                   method: 'DELETE',

// //                   headers: {
// //                     Accept: 'application/json',
// //                     Authorization: `Bearer ${token}`,
// //                   },
// //                 }
// //               );

// //               let data = {};

// //               try {
// //                 data = await response.json();
// //               } catch (error) {
// //                 data = {};
// //               }

// //               console.log(
// //                 'Delete Task Response:',
// //                 data
// //               );

// //               // ==================================================
// //               // SESSION EXPIRED
// //               // ==================================================

// //               if (response.status === 401) {
// //                 Alert.alert(
// //                   'Session Expired',
// //                   'Please login again.',
// //                   [
// //                     {
// //                       text: 'OK',
// //                       onPress: () =>
// //                         goToLogin(navigation),
// //                     },
// //                   ]
// //                 );

// //                 return;
// //               }

// //               // ==================================================
// //               // CHECK RESPONSE
// //               // ==================================================

// //               if (
// //                 !response.ok ||
// //                 !data?.success
// //               ) {
// //                 throw new Error(
// //                   data?.message ||
// //                     'Failed to delete task'
// //                 );
// //               }

// //               // ==================================================
// //               // SUCCESS
// //               // ==================================================

// //               Alert.alert(
// //                 'Success',
// //                 data?.message ||
// //                   'Task deleted successfully.',
// //                 [
// //                   {
// //                     text: 'OK',
// //                     onPress: () => {
// //                       navigation.goBack();
// //                     },
// //                   },
// //                 ]
// //               );

// //             } catch (error) {
// //               console.log(
// //                 'Delete Task Error:',
// //                 error
// //               );

// //               Alert.alert(
// //                 'Error',
// //                 error?.message ||
// //                   'Unable to connect to the server.'
// //               );

// //             } finally {
// //               setLoading(false);
// //             }
// //           },
// //         },
// //       ]
// //     );
// //   };

// //   // ============================================================
// //   // RENDER
// //   // ============================================================

// //   return (
// //     <SafeAreaView style={[styles.container, { backgroundColor: bgColor }]}>
// //       <StatusBar
// //         barStyle={isDark ? 'light-content' : 'dark-content'}
// //         backgroundColor={bgColor}
// //       />

// //       {/* ======================================================
// //           HEADER
// //       ====================================================== */}
// //       <View style={styles.header}>
// //         <TouchableOpacity
// //           style={styles.iconTouchable}
// //           onPress={() => navigation.goBack()}
// //           disabled={loading}
// //           hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
// //           activeOpacity={0.7}
// //         >
// //           <Icon name="arrow-back" size={24} color={textColor} />
// //         </TouchableOpacity>

// //         <View style={[styles.headerBox, { backgroundColor: headerBoxBg }]}>
// //           <Text
// //             style={[styles.headerText, { color: textColor }]}
// //             numberOfLines={1}
// //             ellipsizeMode="tail"
// //           >
// //             {task.groupName || 'Group Task'}
// //           </Text>
// //         </View>

// //         <TouchableOpacity
// //           style={styles.iconTouchable}
// //           onPress={DeleteTask}
// //           disabled={loading}
// //           hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
// //           activeOpacity={0.7}
// //         >
// //           <Icon name="trash-outline" size={22} color="#EF4444" />
// //         </TouchableOpacity>
// //       </View>

// //       {/* ======================================================
// //           MAIN CONTENT AREA (SCROLLABLE FOR MOBILE FIT)
// //       ====================================================== */}
// //       <ScrollView
// //         style={styles.scrollArea}
// //         contentContainerStyle={styles.scrollContent}
// //         showsVerticalScrollIndicator={false}
// //         bounces={true}
// //       >
// //         {/* ======================================================
// //             TASK CARD
// //         ====================================================== */}
// //         <View style={[styles.card, { backgroundColor: cardBg, borderColor }]}>
          
// //           {/* CARD HEADER / TITLE SECTION */}
// //           <View style={styles.cardHeader}>
// //             <Text style={[styles.sectionSubtitle, { color: subTextColor }]}>
// //               TASK DETAILS
// //             </Text>
// //             <Text style={[styles.taskTitle, { color: textColor }]}>
// //               {task.title || 'NO TITLE'}
// //             </Text>
// //           </View>

// //           <View style={[styles.divider, { backgroundColor: borderColor }]} />

// //           {/* DESCRIPTION */}
// //           {task.description ? (
// //             <View style={styles.descContainer}>
// //               <Text style={[styles.fieldLabel, { color: subTextColor }]}>
// //                 Description
// //               </Text>
// //               <Text style={[styles.descText, { color: textColor }]}>
// //                 {task.description}
// //               </Text>
// //             </View>
// //           ) : null}

// //           {/* ====================================================
// //               TASK INFORMATION GRID
// //           ==================================================== */}
// //           <View style={styles.infoGrid}>
            
// //             <View style={styles.infoRow}>
// //               <View style={styles.infoLabelGroup}>
// //                 <Icon name="person-outline" size={16} color={subTextColor} />
// //                 <Text style={[styles.infoLabel, { color: subTextColor }]}>From</Text>
// //               </View>
// //               <Text style={[styles.infoValue, { color: textColor }]} numberOfLines={1}>
// //                 {task.from || task.createdByName || 'Group Member'}
// //               </Text>
// //             </View>

// //             <View style={styles.infoRow}>
// //               <View style={styles.infoLabelGroup}>
// //                 <Icon name="arrow-forward-circle-outline" size={16} color={subTextColor} />
// //                 <Text style={[styles.infoLabel, { color: subTextColor }]}>To</Text>
// //               </View>
// //               <Text style={[styles.infoValue, { color: textColor }]}>
// //                 Me
// //               </Text>
// //             </View>

// //             <View style={styles.infoRow}>
// //               <View style={styles.infoLabelGroup}>
// //                 <Icon name="calendar-outline" size={16} color={subTextColor} />
// //                 <Text style={[styles.infoLabel, { color: subTextColor }]}>Date</Text>
// //               </View>
// //               <Text style={[styles.infoValue, { color: textColor }]}>
// //                 {task.dueDate || 'N/A'}
// //               </Text>
// //             </View>

// //             <View style={styles.infoRow}>
// //               <View style={styles.infoLabelGroup}>
// //                 <Icon name="time-outline" size={16} color={subTextColor} />
// //                 <Text style={[styles.infoLabel, { color: subTextColor }]}>Time</Text>
// //               </View>
// //               <Text style={[styles.infoValue, { color: textColor }]}>
// //                 {task.dueTime || 'N/A'}
// //               </Text>
// //             </View>

// //             <View style={[styles.infoRow, { borderBottomWidth: 0 }]}>
// //               <View style={styles.infoLabelGroup}>
// //                 <Icon name="information-circle-outline" size={16} color={subTextColor} />
// //                 <Text style={[styles.infoLabel, { color: subTextColor }]}>Status</Text>
// //               </View>
// //               <View style={[
// //                 styles.statusBadge, 
// //                 { backgroundColor: picked ? 'rgba(34, 197, 94, 0.15)' : 'rgba(245, 158, 11, 0.15)' }
// //               ]}>
// //                 <View style={[
// //                   styles.statusDot, 
// //                   { backgroundColor: picked ? '#22C55E' : '#F59E0B' }
// //                 ]} />
// //                 <Text style={[
// //                   styles.statusText, 
// //                   { color: picked ? '#15803D' : '#B45309' }
// //                 ]}>
// //                   {picked ? 'Completed' : 'Pending'}
// //                 </Text>
// //               </View>
// //             </View>

// //           </View>
// //         </View>

// //         {/* ======================================================
// //             BUTTONS
// //         ====================================================== */}
// //         <View style={styles.btnWrap}>
          
// //           {/* PICK TASK BUTTON */}
// //           <TouchableOpacity
// //             style={[
// //               styles.mainBtn,
// //               picked && styles.pickedBtn,
// //               loading && styles.disabledBtn,
// //             ]}
// //             onPress={PickTaskByMe}
// //             disabled={picked || loading}
// //             activeOpacity={0.8}
// //           >
// //             {loading ? (
// //               <ActivityIndicator color="#FFFFFF" size="small" />
// //             ) : (
// //               <View style={styles.btnContent}>
// //                 <Text style={styles.mainBtnText}>
// //                   {picked ? 'ALREADY PICKED' : 'PICK TASK'}
// //                 </Text>
// //                 {picked && (
// //                   <View style={styles.checkBox}>
// //                     <Icon name="checkmark" size={14} color="#15803D" />
// //                   </View>
// //                 )}
// //               </View>
// //             )}
// //           </TouchableOpacity>

// //           {/* IGNORE BUTTON */}
// //           <TouchableOpacity
// //             style={[
// //               styles.secondaryBtn,
// //               { borderColor: isDark ? '#475569' : '#CBD5E1' },
// //               loading && styles.disabledBtn,
// //             ]}
// //             onPress={() => navigation.goBack()}
// //             disabled={loading}
// //             activeOpacity={0.7}
// //           >
// //             <Text style={[styles.secondaryBtnText, { color: textColor }]}>
// //               IGNORE
// //             </Text>
// //           </TouchableOpacity>

// //         </View>
// //       </ScrollView>

// //       {/* ======================================================
// //           BOTTOM NAVIGATION BAR
// //       ====================================================== */}
// //       <View style={[styles.bottomNavContainer, { backgroundColor: bottomNavBg }]}>
// //         <TouchableOpacity
// //           style={styles.navTab}
// //           onPress={() => navigation.navigate('HomeDashboard')}
// //           activeOpacity={0.6}
// //         >
// //           <Icon name="home-outline" size={22} color="#94A3B8" />
// //           <Text style={styles.navLabel}>Home</Text>
// //         </TouchableOpacity>

// //         <TouchableOpacity
// //           style={styles.navTab}
// //           onPress={() => navigation.navigate('ContactScreen')}
// //           activeOpacity={0.6}
// //         >
// //           <Icon name="people-outline" size={22} color="#94A3B8" />
// //           <Text style={styles.navLabel}>Contacts</Text>
// //         </TouchableOpacity>

// //         <TouchableOpacity
// //           style={styles.navTab}
// //           onPress={() => navigation.navigate('TimeBasedHistoryScreen')}
// //           activeOpacity={0.6}
// //         >
// //           <Icon name="time-outline" size={22} color="#94A3B8" />
// //           <Text style={styles.navLabel}>History</Text>
// //         </TouchableOpacity>

// //         <TouchableOpacity
// //           style={styles.navTab}
// //           onPress={() => navigation.navigate('SettingScreen')}
// //           activeOpacity={0.6}
// //         >
// //           <Icon name="settings-outline" size={22} color="#94A3B8" />
// //           <Text style={styles.navLabel}>Settings</Text>
// //         </TouchableOpacity>
// //       </View>

// //     </SafeAreaView>
// //   );
// // };

// // export default TaskGroupOverviewScreen;

// // // ============================================================
// // // STYLES
// // // ============================================================

// // const styles = StyleSheet.create({
// //   container: {
// //     flex: 1,
// //   },

// //   // HEADER
// //   header: {
// //     flexDirection: 'row',
// //     alignItems: 'center',
// //     justifyContent: 'space-between',
// //     paddingHorizontal: 20,
// //     paddingTop: Platform.OS === 'android' ? 12 : 8,
// //     paddingBottom: 12,
// //   },

// //   iconTouchable: {
// //     width: 40,
// //     height: 40,
// //     borderRadius: 20,
// //     alignItems: 'center',
// //     justifyContent: 'center',
// //   },

// //   headerBox: {
// //     maxWidth: width * 0.6,
// //     paddingHorizontal: 16,
// //     paddingVertical: 8,
// //     borderRadius: 20,
// //     alignItems: 'center',
// //     justifyContent: 'center',
// //   },

// //   headerText: {
// //     fontSize: 15,
// //     fontWeight: '700',
// //     letterSpacing: 0.5,
// //   },

// //   // SCROLL CONTENT AREA
// //   scrollArea: {
// //     flex: 1,
// //   },

// //   scrollContent: {
// //     paddingHorizontal: 20,
// //     paddingTop: 12,
// //     paddingBottom: 24,
// //   },

// //   // CARD
// //   card: {
// //     borderRadius: 20,
// //     padding: 20,
// //     borderWidth: 1,
// //     shadowColor: '#000',
// //     shadowOffset: { width: 0, height: 4 },
// //     shadowOpacity: 0.05,
// //     shadowRadius: 10,
// //     elevation: 3,
// //   },

// //   cardHeader: {
// //     marginBottom: 12,
// //   },

// //   sectionSubtitle: {
// //     fontSize: 11,
// //     fontWeight: '800',
// //     letterSpacing: 1.5,
// //     marginBottom: 6,
// //     textTransform: 'uppercase',
// //   },

// //   taskTitle: {
// //     fontSize: 20,
// //     fontWeight: '800',
// //     lineHeight: 26,
// //   },

// //   divider: {
// //     height: 1,
// //     width: '100%',
// //     marginVertical: 14,
// //   },

// //   descContainer: {
// //     marginBottom: 16,
// //   },

// //   fieldLabel: {
// //     fontSize: 12,
// //     fontWeight: '600',
// //     marginBottom: 4,
// //   },

// //   descText: {
// //     fontSize: 15,
// //     lineHeight: 22,
// //     fontWeight: '400',
// //   },

// //   // INFO GRID
// //   infoGrid: {
// //     marginTop: 8,
// //   },

// //   infoRow: {
// //     flexDirection: 'row',
// //     alignItems: 'center',
// //     justifyContent: 'space-between',
// //     paddingVertical: 12,
// //     borderBottomWidth: StyleSheet.hairlineWidth,
// //     borderBottomColor: 'rgba(148, 163, 184, 0.2)',
// //   },

// //   infoLabelGroup: {
// //     flexDirection: 'row',
// //     alignItems: 'center',
// //     gap: 8,
// //   },

// //   infoLabel: {
// //     fontSize: 14,
// //     fontWeight: '500',
// //   },

// //   infoValue: {
// //     fontSize: 14,
// //     fontWeight: '600',
// //     maxWidth: '55%',
// //     textAlign: 'right',
// //   },

// //   statusBadge: {
// //     flexDirection: 'row',
// //     alignItems: 'center',
// //     paddingHorizontal: 10,
// //     paddingVertical: 4,
// //     borderRadius: 12,
// //     gap: 6,
// //   },

// //   statusDot: {
// //     width: 6,
// //     height: 6,
// //     borderRadius: 3,
// //   },

// //   statusText: {
// //     fontSize: 13,
// //     fontWeight: '700',
// //   },

// //   // BUTTONS
// //   btnWrap: {
// //     marginTop: 28,
// //     alignItems: 'center',
// //     gap: 12,
// //   },

// //   mainBtn: {
// //     width: '100%',
// //     height: 52,
// //     backgroundColor: '#2563EB',
// //     borderRadius: 16,
// //     justifyContent: 'center',
// //     alignItems: 'center',
// //     shadowColor: '#2563EB',
// //     shadowOffset: { width: 0, height: 4 },
// //     shadowOpacity: 0.25,
// //     shadowRadius: 8,
// //     elevation: 4,
// //   },

// //   pickedBtn: {
// //     backgroundColor: '#16A34A',
// //     shadowColor: '#16A34A',
// //   },

// //   disabledBtn: {
// //     opacity: 0.65,
// //   },

// //   btnContent: {
// //     flexDirection: 'row',
// //     alignItems: 'center',
// //     justifyContent: 'center',
// //     gap: 10,
// //   },

// //   mainBtnText: {
// //     color: '#FFFFFF',
// //     fontSize: 15,
// //     fontWeight: '700',
// //     letterSpacing: 0.8,
// //   },

// //   checkBox: {
// //     width: 22,
// //     height: 22,
// //     backgroundColor: '#FFFFFF',
// //     borderRadius: 11,
// //     justifyContent: 'center',
// //     alignItems: 'center',
// //   },

// //   secondaryBtn: {
// //     width: '100%',
// //     height: 50,
// //     backgroundColor: 'transparent',
// //     borderWidth: 1.5,
// //     borderRadius: 16,
// //     justifyContent: 'center',
// //     alignItems: 'center',
// //   },

// //   secondaryBtnText: {
// //     fontSize: 14,
// //     fontWeight: '700',
// //     letterSpacing: 0.8,
// //   },

// //   // BOTTOM NAVIGATION
// //   bottomNavContainer: {
// //     height: 64,
// //     flexDirection: 'row',
// //     alignItems: 'center',
// //     justifyContent: 'space-around',
// //     borderTopWidth: StyleSheet.hairlineWidth,
// //     borderTopColor: 'rgba(148, 163, 184, 0.2)',
// //     paddingHorizontal: 8,
// //   },

// //   navTab: {
// //     flex: 1,
// //     alignItems: 'center',
// //     justifyContent: 'center',
// //     paddingVertical: 6,
// //   },

// //   navLabel: {
// //     fontSize: 10,
// //     fontWeight: '600',
// //     color: '#94A3B8',
// //     marginTop: 2,
// //   },
// // });






































// // // import React, { useState } from 'react';

// // // import {
// // //   SafeAreaView,
// // //   View,
// // //   Text,
// // //   StyleSheet,
// // //   TouchableOpacity,
// // //   Alert,
// // // } from 'react-native';

// // // import Icon from '@react-native-vector-icons/ionicons';
// // // import AsyncStorage from '@react-native-async-storage/async-storage';

// // // import { BASE_URL } from '../../config/api';
// // // import { useTheme } from '../../context/ThemeContext';


// // // // ============================================================
// // // // GO TO LOGIN
// // // // Same navigation logic used in HomeDashboard
// // // // ============================================================

// // // const goToLogin = navigation => {
// // //   navigation.reset({
// // //     index: 0,
// // //     routes: [
// // //       {
// // //         name: 'AuthStack',
// // //         state: {
// // //           routes: [{ name: 'Login' }],
// // //         },
// // //       },
// // //     ],
// // //   });
// // // };


// // // // ============================================================
// // // // TASK GROUP OVERVIEW SCREEN
// // // // ============================================================

// // // const TaskGroupOverviewScreen = ({ navigation, route }) => {
// // //   const { theme } = useTheme();

// // //   const task = route?.params?.task || {};

// // //   const [picked, setPicked] = useState(
// // //     task?.isCompleted || false
// // //   );

// // //   const [loading, setLoading] = useState(false);


// // //   // ============================================================
// // //   // GET JWT TOKEN
// // //   // ============================================================

// // //   const getToken = async () => {
// // //     try {
// // //       // Same key used by HomeDashboard / LoginScreen
// // //       const token = await AsyncStorage.getItem('token');

// // //       if (!token) {
// // //         Alert.alert(
// // //           'Session Expired',
// // //           'Your session has expired. Please login again.',
// // //           [
// // //             {
// // //               text: 'OK',
// // //               onPress: () => goToLogin(navigation),
// // //             },
// // //           ]
// // //         );

// // //         return null;
// // //       }

// // //       return token;
// // //     } catch (error) {
// // //       console.log('Get Token Error:', error);

// // //       Alert.alert(
// // //         'Error',
// // //         'Unable to read your session.'
// // //       );

// // //       return null;
// // //     }
// // //   };


// // //   // ============================================================
// // //   // PICK TASK / MARK TASK AS DONE
// // //   // ============================================================

// // //   const PickTaskByMe = async () => {
// // //     if (picked) {
// // //       return;
// // //     }

// // //     if (!task?.id) {
// // //       Alert.alert(
// // //         'Error',
// // //         'Task ID is missing.'
// // //       );
// // //       return;
// // //     }

// // //     try {
// // //       setLoading(true);

// // //       const token = await getToken();

// // //       if (!token) {
// // //         return;
// // //       }

// // //       // IMPORTANT:
// // //       // HomeDashboard uses:
// // //       // POST /Task/{id}/done
// // //       //
// // //       // NOT:
// // //       // /tasks/{id}/done

// // //       const response = await fetch(
// // //         `${BASE_URL}/Task/${task.id}/done`,
// // //         {
// // //           method: 'POST',

// // //           headers: {
// // //             Accept: 'application/json',
// // //             Authorization: `Bearer ${token}`,
// // //           },
// // //         }
// // //       );

// // //       let data = {};

// // //       try {
// // //         data = await response.json();
// // //       } catch (error) {
// // //         data = {};
// // //       }

// // //       console.log(
// // //         'Pick Task Response:',
// // //         data
// // //       );


// // //       // ========================================================
// // //       // SESSION EXPIRED
// // //       // ========================================================

// // //       if (response.status === 401) {
// // //         Alert.alert(
// // //           'Session Expired',
// // //           'Please login again.',
// // //           [
// // //             {
// // //               text: 'OK',
// // //               onPress: () => goToLogin(navigation),
// // //             },
// // //           ]
// // //         );

// // //         return;
// // //       }


// // //       // ========================================================
// // //       // CHECK RESPONSE
// // //       // ========================================================

// // //       if (!response.ok || !data?.success) {
// // //         throw new Error(
// // //           data?.message ||
// // //           'Failed to pick task'
// // //         );
// // //       }


// // //       // ========================================================
// // //       // SUCCESS
// // //       // ========================================================

// // //       setPicked(true);

// // //       Alert.alert(
// // //         '✅ Task Picked!',
// // //         `"${task.title || 'Task'}" has been picked and marked as done. It will now appear in your history.`,
// // //         [
// // //           {
// // //             text: 'OK',
// // //             onPress: () => {
// // //               navigation.goBack();
// // //             },
// // //           },
// // //         ]
// // //       );

// // //     } catch (error) {
// // //       console.log(
// // //         'Pick Task Error:',
// // //         error
// // //       );

// // //       Alert.alert(
// // //         'Error',
// // //         error?.message ||
// // //           'Unable to connect to the server.'
// // //       );

// // //     } finally {
// // //       setLoading(false);
// // //     }
// // //   };


// // //   // ============================================================
// // //   // DELETE TASK
// // //   // ============================================================

// // //   const DeleteTask = () => {
// // //     if (!task?.id) {
// // //       Alert.alert(
// // //         'Error',
// // //         'Task ID is missing.'
// // //       );
// // //       return;
// // //     }

// // //     Alert.alert(
// // //       'Delete Task',
// // //       'Are you sure you want to delete this task?',
// // //       [
// // //         {
// // //           text: 'Cancel',
// // //           style: 'cancel',
// // //         },

// // //         {
// // //           text: 'Delete',
// // //           style: 'destructive',

// // //           onPress: async () => {
// // //             try {
// // //               setLoading(true);

// // //               const token = await getToken();

// // //               if (!token) {
// // //                 return;
// // //               }

// // //               // IMPORTANT:
// // //               // HomeDashboard uses:
// // //               // DELETE /Task/task/{id}
// // //               //
// // //               // NOT:
// // //               // /tasks/{id}

// // //               const response = await fetch(
// // //                 `${BASE_URL}/Task/task/${task.id}`,
// // //                 {
// // //                   method: 'DELETE',

// // //                   headers: {
// // //                     Accept: 'application/json',
// // //                     Authorization: `Bearer ${token}`,
// // //                   },
// // //                 }
// // //               );

// // //               let data = {};

// // //               try {
// // //                 data = await response.json();
// // //               } catch (error) {
// // //                 data = {};
// // //               }

// // //               console.log(
// // //                 'Delete Task Response:',
// // //                 data
// // //               );


// // //               // ==================================================
// // //               // SESSION EXPIRED
// // //               // ==================================================

// // //               if (response.status === 401) {
// // //                 Alert.alert(
// // //                   'Session Expired',
// // //                   'Please login again.',
// // //                   [
// // //                     {
// // //                       text: 'OK',
// // //                       onPress: () =>
// // //                         goToLogin(navigation),
// // //                     },
// // //                   ]
// // //                 );

// // //                 return;
// // //               }


// // //               // ==================================================
// // //               // CHECK RESPONSE
// // //               // ==================================================

// // //               if (
// // //                 !response.ok ||
// // //                 !data?.success
// // //               ) {
// // //                 throw new Error(
// // //                   data?.message ||
// // //                     'Failed to delete task'
// // //                 );
// // //               }


// // //               // ==================================================
// // //               // SUCCESS
// // //               // ==================================================

// // //               Alert.alert(
// // //                 'Success',
// // //                 data?.message ||
// // //                   'Task deleted successfully.',
// // //                 [
// // //                   {
// // //                     text: 'OK',
// // //                     onPress: () => {
// // //                       navigation.goBack();
// // //                     },
// // //                   },
// // //                 ]
// // //               );

// // //             } catch (error) {
// // //               console.log(
// // //                 'Delete Task Error:',
// // //                 error
// // //               );

// // //               Alert.alert(
// // //                 'Error',
// // //                 error?.message ||
// // //                   'Unable to connect to the server.'
// // //               );

// // //             } finally {
// // //               setLoading(false);
// // //             }
// // //           },
// // //         },
// // //       ]
// // //     );
// // //   };


// // //   // ============================================================
// // //   // RENDER
// // //   // ============================================================

// // //   return (
// // //     <SafeAreaView
// // //       style={[
// // //         styles.container,
// // //         {
// // //           backgroundColor: theme.bg,
// // //         },
// // //       ]}
// // //     >

// // //       {/* ======================================================
// // //           HEADER
// // //       ====================================================== */}

// // //       <View style={styles.header}>

// // //         <TouchableOpacity
// // //           onPress={() => navigation.goBack()}
// // //           disabled={loading}
// // //         >
// // //           <Icon
// // //             name="arrow-back"
// // //             size={22}
// // //             color={theme.text}
// // //           />
// // //         </TouchableOpacity>


// // //         <View
// // //           style={[
// // //             styles.headerBox,
// // //             {
// // //               backgroundColor:
// // //                 theme.headerBox,
// // //             },
// // //           ]}
// // //         >
// // //           <Text
// // //             style={[
// // //               styles.headerText,
// // //               {
// // //                 color: theme.text,
// // //               },
// // //             ]}
// // //           >
// // //             {task.groupName ||
// // //               'Group Task'}
// // //           </Text>
// // //         </View>


// // //         <TouchableOpacity
// // //           onPress={DeleteTask}
// // //           disabled={loading}
// // //         >
// // //           <Icon
// // //             name="trash-outline"
// // //             size={22}
// // //             color="#E52323"
// // //           />
// // //         </TouchableOpacity>

// // //       </View>


// // //       {/* ======================================================
// // //           TASK CARD
// // //       ====================================================== */}

// // //       <View
// // //         style={[
// // //           styles.card,
// // //           {
// // //             backgroundColor: theme.card,
// // //           },
// // //         ]}
// // //       >

// // //         <Text
// // //           style={[
// // //             styles.descTitle,
// // //             {
// // //               color: theme.text,
// // //             },
// // //           ]}
// // //         >
// // //           DESCRIPTION:
// // //         </Text>


// // //         {/* TITLE */}

// // //         <Text
// // //           style={[
// // //             styles.desc,
// // //             styles.taskTitle,
// // //             {
// // //               color: theme.text,
// // //             },
// // //           ]}
// // //         >
// // //           {task.title || 'NO TITLE'}
// // //         </Text>


// // //         {/* DESCRIPTION */}

// // //         {task.description ? (
// // //           <Text
// // //             style={[
// // //               styles.desc,
// // //               {
// // //                 color: theme.text,
// // //               },
// // //             ]}
// // //           >
// // //             {task.description}
// // //           </Text>
// // //         ) : null}


// // //         {/* ====================================================
// // //             TASK INFORMATION
// // //         ==================================================== */}

// // //         <View style={styles.infoBlock}>

// // //           <Text
// // //             style={[
// // //               styles.info,
// // //               {
// // //                 color: theme.text,
// // //               },
// // //             ]}
// // //           >
// // //             From : {task.from ||
// // //               task.createdByName ||
// // //               'Group Member'}
// // //           </Text>


// // //           <Text
// // //             style={[
// // //               styles.info,
// // //               {
// // //                 color: theme.text,
// // //               },
// // //             ]}
// // //           >
// // //             To : Me
// // //           </Text>


// // //           <Text
// // //             style={[
// // //               styles.info,
// // //               {
// // //                 color: theme.text,
// // //               },
// // //             ]}
// // //           >
// // //             DATE : {task.dueDate ||
// // //               'N/A'}
// // //           </Text>


// // //           <Text
// // //             style={[
// // //               styles.info,
// // //               {
// // //                 color: theme.text,
// // //               },
// // //             ]}
// // //           >
// // //             TIME : {task.dueTime ||
// // //               'N/A'}
// // //           </Text>


// // //           <Text
// // //             style={[
// // //               styles.info,
// // //               {
// // //                 color: theme.text,
// // //               },
// // //             ]}
// // //           >
// // //             STATUS :{' '}
// // //             {picked
// // //               ? '✅ Completed'
// // //               : '🕐 Pending'}
// // //           </Text>

// // //         </View>

// // //       </View>


// // //       {/* ======================================================
// // //           BUTTONS
// // //       ====================================================== */}

// // //       <View style={styles.btnWrap}>

// // //         {/* ====================================================
// // //             PICK TASK
// // //         ==================================================== */}

// // //         <TouchableOpacity
// // //           style={[
// // //             styles.mainBtn,

// // //             picked &&
// // //               styles.pickedBtn,

// // //             loading &&
// // //               styles.disabledBtn,
// // //           ]}
// // //           onPress={PickTaskByMe}
// // //           disabled={
// // //             picked || loading
// // //           }
// // //         >

// // //           <Text style={styles.btnText}>
// // //             {loading
// // //               ? 'PROCESSING...'
// // //               : picked
// // //               ? 'ALREADY PICKED'
// // //               : 'PICK TASK'}
// // //           </Text>


// // //           <View style={styles.checkBox}>

// // //             {picked && (
// // //               <Icon
// // //                 name="checkmark"
// // //                 size={14}
// // //                 color="#4CAF50"
// // //               />
// // //             )}

// // //           </View>

// // //         </TouchableOpacity>


// // //         {/* ====================================================
// // //             IGNORE
// // //         ==================================================== */}

// // //         <TouchableOpacity
// // //           style={[
// // //             styles.secondaryBtn,
// // //             loading &&
// // //               styles.disabledBtn,
// // //           ]}
// // //           onPress={() =>
// // //             navigation.goBack()
// // //           }
// // //           disabled={loading}
// // //         >
// // //           <Text style={styles.btnText}>
// // //             IGNORE
// // //           </Text>
// // //         </TouchableOpacity>

// // //       </View>


// // //       {/* ======================================================
// // //           BOTTOM NAVIGATION
// // //       ====================================================== */}

// // //       <View
// // //         style={[
// // //           styles.bottom,
// // //           {
// // //             backgroundColor:
// // //               theme.bottomNav,
// // //           },
// // //         ]}
// // //       >

// // //         {/* HOME */}

// // //         <TouchableOpacity
// // //           style={styles.iconBtn}
// // //           onPress={() =>
// // //             navigation.navigate(
// // //               'HomeDashboard'
// // //             )
// // //           }
// // //         >
// // //           <Icon
// // //             name="home"
// // //             size={24}
// // //             color="#fff"
// // //           />
// // //         </TouchableOpacity>


// // //         {/* CONTACTS */}

// // //         <TouchableOpacity
// // //           style={styles.iconBtn}
// // //           onPress={() =>
// // //             navigation.navigate(
// // //               'ContactScreen'
// // //             )
// // //           }
// // //         >
// // //           <Icon
// // //             name="people"
// // //             size={24}
// // //             color="#fff"
// // //           />
// // //         </TouchableOpacity>


// // //         {/* HISTORY */}

// // //         <TouchableOpacity
// // //           style={styles.iconBtn}
// // //           onPress={() =>
// // //             navigation.navigate(
// // //               'TimeBasedHistoryScreen'
// // //             )
// // //           }
// // //         >
// // //           <Icon
// // //             name="time"
// // //             size={24}
// // //             color="#fff"
// // //           />
// // //         </TouchableOpacity>


// // //         {/* SETTINGS */}

// // //         <TouchableOpacity
// // //           style={styles.iconBtn}
// // //           onPress={() =>
// // //             navigation.navigate(
// // //               'SettingScreen'
// // //             )
// // //           }
// // //         >
// // //           <Icon
// // //             name="settings"
// // //             size={24}
// // //             color="#fff"
// // //           />
// // //         </TouchableOpacity>

// // //       </View>

// // //     </SafeAreaView>
// // //   );
// // // };


// // // export default TaskGroupOverviewScreen;


// // // // ============================================================
// // // // STYLES
// // // // ============================================================

// // // const styles = StyleSheet.create({

// // //   container: {
// // //     flex: 1,
// // //     backgroundColor: '#B7C9DB',
// // //     paddingHorizontal: 16,
// // //   },


// // //   // ==========================================================
// // //   // HEADER
// // //   // ==========================================================

// // //   header: {
// // //     flexDirection: 'row',
// // //     justifyContent: 'space-between',
// // //     alignItems: 'center',
// // //     marginTop: 10,
// // //   },

// // //   headerBox: {
// // //     backgroundColor: '#fff',
// // //     paddingHorizontal: 18,
// // //     paddingVertical: 6,
// // //     borderRadius: 10,
// // //     elevation: 3,
// // //   },

// // //   headerText: {
// // //     fontWeight: '800',
// // //     letterSpacing: 1,
// // //   },


// // //   // ==========================================================
// // //   // CARD
// // //   // ==========================================================

// // //   card: {
// // //     marginTop: 30,
// // //     borderRadius: 18,
// // //     paddingVertical: 30,
// // //     paddingHorizontal: 20,
// // //     alignItems: 'center',
// // //     elevation: 4,
// // //   },

// // //   descTitle: {
// // //     fontWeight: '800',
// // //     letterSpacing: 2,
// // //     textDecorationLine: 'underline',
// // //     marginBottom: 14,
// // //   },

// // //   desc: {
// // //     letterSpacing: 1,
// // //     marginBottom: 8,
// // //     textAlign: 'center',
// // //   },

// // //   taskTitle: {
// // //     fontWeight: '800',
// // //     fontSize: 17,
// // //   },


// // //   // ==========================================================
// // //   // INFORMATION
// // //   // ==========================================================

// // //   infoBlock: {
// // //     marginTop: 20,
// // //     alignSelf: 'flex-start',
// // //   },

// // //   info: {
// // //     fontWeight: '700',
// // //     marginBottom: 8,
// // //     letterSpacing: 1,
// // //   },


// // //   // ==========================================================
// // //   // BUTTONS
// // //   // ==========================================================

// // //   btnWrap: {
// // //     marginTop: 40,
// // //     alignItems: 'center',
// // //     gap: 16,
// // //   },

// // //   mainBtn: {
// // //     width: '60%',
// // //     backgroundColor: '#000',
// // //     paddingVertical: 14,
// // //     borderRadius: 30,
// // //     flexDirection: 'row',
// // //     justifyContent: 'center',
// // //     alignItems: 'center',
// // //     elevation: 5,
// // //   },

// // //   pickedBtn: {
// // //     backgroundColor: '#4CAF50',
// // //   },

// // //   disabledBtn: {
// // //     opacity: 0.6,
// // //   },

// // //   checkBox: {
// // //     position: 'absolute',
// // //     right: 16,
// // //     width: 20,
// // //     height: 20,
// // //     backgroundColor: '#fff',
// // //     justifyContent: 'center',
// // //     alignItems: 'center',
// // //     borderRadius: 4,
// // //   },

// // //   secondaryBtn: {
// // //     width: '60%',
// // //     backgroundColor: '#555',
// // //     paddingVertical: 14,
// // //     borderRadius: 30,
// // //     alignItems: 'center',
// // //     elevation: 5,
// // //   },

// // //   btnText: {
// // //     color: '#fff',
// // //     fontWeight: '800',
// // //     letterSpacing: 1,
// // //   },


// // //   // ==========================================================
// // //   // BOTTOM NAVIGATION
// // //   // ==========================================================

// // //   bottom: {
// // //     position: 'absolute',
// // //     bottom: 0,
// // //     left: 0,
// // //     right: 0,
// // //     width: '109%',
// // //     height: 65,
// // //     flexDirection: 'row',
// // //     justifyContent: 'space-around',
// // //     alignItems: 'center',
// // //     paddingHorizontal: 10,
// // //     elevation: 10,
// // //   },

// // //   iconBtn: {
// // //     flex: 1,
// // //     alignItems: 'center',
// // //     justifyContent: 'center',
// // //     height: '100%',
// // //   },
// // // });
