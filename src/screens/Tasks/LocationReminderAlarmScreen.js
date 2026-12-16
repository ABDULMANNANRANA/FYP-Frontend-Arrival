import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import Icon from '@react-native-vector-icons/ionicons';

import { apiClient } from '../../utils/apiClient';
import { clearSession } from '../../utils/session';
import { useTheme } from '../../context/ThemeContext';
import { useCurrentLocation } from '../../context/LocationContext';
import { buildOsmMapHtml } from '../../services/osmMap';
import {
  distanceToTask,
  formatCoordinates,
  formatDistance,
  taskCoordinates,
  taskRadiusMeters,
} from '../../services/location';
import {
  snoozeLocationReminder,
} from '../../utils/locationReminders';

// ---------------------------------------------------------------------
// Helpers (same formatting contract as ReminderAlarmScreen)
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

const MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const formatDate = value => {
  if (!value) return null;
  const parts = String(value).slice(0, 10).split('-');
  if (parts.length !== 3) return String(value);
  const month = MONTHS[Number(parts[1]) - 1] || parts[1];
  return `${Number(parts[2])} ${month} ${parts[0]}`;
};

/** "09:30:00" / "09:30" -> "9:30 AM" */
const formatTime12 = value => {
  if (!value) return null;
  const [hRaw, mRaw] = String(value).slice(0, 5).split(':');
  const h = Number(hRaw);
  const m = Number(mRaw || 0);
  if (!Number.isFinite(h)) return null;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`;
};

const formatClock = date => {
  const h = date.getHours();
  const m = date.getMinutes();
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`;
};

const SNOOZE_OPTIONS = [5, 10, 15, 30, 60];

// ---------------------------------------------------------------------
// Screen
//
// The place twin of ReminderAlarmScreen:
//
//   * ReminderAlarmScreen        — TIME alarms ("30 minutes left" /
//                                  "it's time"), opened by
//                                  utils/reminderScheduler.
//   * LOCATION ReminderAlarmScreen (this file) — PLACE alarms, opened
//                                  by components/GeofenceWatcher when
//                                  the phone enters the geofence of a
//                                  Location Based task's saved place.
//
// Serves BOTH schedule flavours of a Location Based task:
//
//   * Location + Time based     → the card shows the due date & time
//   * Location + Non time based → the card shows "Anytime — do this
//                                 when you arrive"
//
// Always shows the map: the saved place pin, the alert-radius circle
// and the phone's live position.
//
// Route params:
//   task            the geofence feed row (id, title, place, schedule…)
//   distanceMeters  distance to the place when the geofence fired
//   alsoNear        other arrived tasks [ { id, title, distanceMeters } ]
// ---------------------------------------------------------------------
const LocationReminderAlarmScreen = ({ navigation, route }) => {
  const { isDark } = useTheme();
  const { position } = useCurrentLocation();

  const { task: taskParam, distanceMeters, alsoNear, reAlert, demoTrip = false, demoCanMarkDone = true, demoArrivalTitle } = route?.params || {};

  const [detail, setDetail] = useState(null);
  const [busyAction, setBusyAction] = useState(''); // 'done' | 'snooze' | 'reenter' | ''
  const [snoozeMinutes, setSnoozeMinutes] = useState(10);
  const [mapReady, setMapReady] = useState(false);

  const webViewRef = useRef(null);

  // Live task view: the geofence feed row refined by GET /LocationReminder/{id}.
  const task = useMemo(
    () => ({ ...(taskParam || {}), ...(detail || {}) }),
    [taskParam, detail],
  );

  const taskTitle = task?.title || 'Task';
  const taskIsDone = Boolean(task?.isCompleted) ||
    ['done', 'completed'].includes(String(task?.status || '').toLowerCase());
  const isTimeBased = !!(task?.isTimeBased && task?.dueTime);
  const dueTime = formatTime12(task?.dueTime);
  const dueDate = formatDate(task?.dueDate);

  const place = taskCoordinates(task);
  const radiusMeters = taskRadiusMeters(task);

  const colors = useMemo(
    () => ({
      bg: isDark ? '#0B1220' : '#EEF3F9',
      card: isDark ? '#162032' : '#FFFFFF',
      text: isDark ? '#F1F5F9' : '#0F172A',
      muted: isDark ? '#94A3B8' : '#64748B',
      border: isDark ? '#263650' : '#E2E8F0',
      primary: '#2563EB',
      primarySoft: isDark ? 'rgba(59,130,246,0.16)' : 'rgba(37,99,235,0.10)',
      // Distinct alarm colour from the time screens
      // (amber = advance, red = due, teal = you've arrived).
      heroBg: '#0F766E',
      success: '#16A34A',
    }),
    [isDark],
  );

  // Distance to the saved place: live when GPS is flowing, otherwise
  // the value captured at arrival.
  const liveDistance =
    place && position ? distanceToTask(position, task) : null;
  const shownDistance = demoTrip
    ? Number(distanceMeters ?? 0)
    : Number.isFinite(liveDistance)
    ? liveDistance
    : Number.isFinite(Number(distanceMeters))
    ? Number(distanceMeters)
    : null;

  const busy = busyAction !== '';

  // -------------------------------------------------------------------
  // REFRESH the task on mount — it may have been completed or edited
  // since the geofence fired. Falls back to the params payload when
  // offline, so the alarm still works without a server.
  // -------------------------------------------------------------------
  useEffect(() => {
    // Demo trip payloads already contain the full task. Group-arrival tasks
    // are not eligible for the personal LocationReminder lookup endpoint.
    if (!taskParam?.id || demoTrip) return undefined;
    let active = true;

    (async () => {
      try {
        const response = await apiClient(`/LocationReminder/${taskParam.id}`);
        if (active && response?.data) {
          setDetail(response.data);
        }
      } catch (failure) {
        // Offline / already handled session expiry: keep the payload.
      }
    })();

    return () => {
      active = false;
    };
  }, [taskParam?.id, demoTrip]);

  // -------------------------------------------------------------------
  // MAP — the OpenStreetMap view of the saved place.
  // Built ONCE (read-only mode: fixed pin + circle on the place); the
  // live position is pushed into it with setUser() so the map never
  // reloads mid-alarm.
  // -------------------------------------------------------------------
  const mapHtml = useMemo(() => {
    if (!place) return null;

    return buildOsmMapHtml({
      latitude: place.latitude,
      longitude: place.longitude,
      radius: radiusMeters,
      userLatitude: demoTrip ? place.latitude : null,
      userLongitude: demoTrip ? place.longitude : null,
      readOnly: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place?.latitude, place?.longitude, radiusMeters, demoTrip]);

  useEffect(() => {
    if (demoTrip || !mapReady || !position) return;
    webViewRef.current?.injectJavaScript(
      `window.setUser && window.setUser(${position.latitude}, ${position.longitude}); true;`,
    );
  }, [demoTrip, mapReady, position]);

  const fitBoth = useCallback(() => {
    webViewRef.current?.injectJavaScript(
      position && !demoTrip
        ? `window.setUser && window.setUser(${position.latitude}, ${position.longitude}); window.fitBoth && window.fitBoth(); true;`
        : 'window.fitBoth && window.fitBoth(); true;',
    );
  }, [demoTrip, position]);

  const openInMaps = useCallback(() => {
    if (!place) return;
    const url =
      `https://www.openstreetmap.org/?mlat=${place.latitude}&mlon=${place.longitude}` +
      `#map=17/${place.latitude}/${place.longitude}`;
    Linking.openURL(url).catch(() => {
      Alert.alert('Error', 'Could not open the map.');
    });
  }, [place]);

  const handleApiError = (error, fallback) => {
    if (error?.isSessionExpired) {
      Alert.alert('Session Expired', 'Please login again.', [
        { text: 'OK', onPress: () => goToLogin(navigation) },
      ]);
      return;
    }
    Alert.alert('Error', error?.message || fallback);
  };

  // -------------------------------------------------------------------
  // MARK AS DONE — POST /api/Task/{id}/done (same endpoint the time
  // alarm uses; a completed place task simply drops out of the geofence
  // feed, so the alarm can never re-fire).
  // -------------------------------------------------------------------
  const handleMarkDone = async () => {
    if (!task?.id) {
      navigation.goBack();
      return;
    }
    setBusyAction('done');
    try {
      await apiClient(`/Task/${task.id}/done`, { method: 'POST' });
      Alert.alert('Task Completed', `"${taskTitle}" has been marked as done.`, [
        { text: 'OK', onPress: () => navigation.goBack() },
      ]);
    } catch (error) {
      handleApiError(error, 'Failed to complete task. Please try again.');
    } finally {
      setBusyAction('');
    }
  };

  // -------------------------------------------------------------------
  // SNOOZE (timer) — "Remind me again in N minutes"
  // POST /api/LocationReminder/{id}/snooze { mode: "timer" }
  // + local re-arm so the geofence watcher raises the alarm again at
  // the wake time even while the user is still inside the radius.
  // -------------------------------------------------------------------
  const handleSnooze = async () => {
    if (!task?.id) {
      navigation.goBack();
      return;
    }
    setBusyAction('snooze');
    try {
      const wakeAt = await snoozeLocationReminder(
        task.id,
        snoozeMinutes,
        'timer',
      );

      Alert.alert(
        'Snoozed',
        `You'll be reminded again at ${formatClock(new Date(wakeAt))}.`,
        [{ text: 'OK', onPress: () => navigation.goBack() }],
      );
    } catch (error) {
      handleApiError(error, 'Failed to snooze the place reminder.');
    } finally {
      setBusyAction('');
    }
  };

  // -------------------------------------------------------------------
  // SNOOZE (re-enter) — "Next time I arrive"
  // POST /api/LocationReminder/{id}/snooze { mode: "reenter" }
  // Silences this visit; the geofence re-arms when the phone leaves
  // the radius and alerts on the NEXT arrival.
  // -------------------------------------------------------------------
  const handleReenter = async () => {
    if (!task?.id) {
      navigation.goBack();
      return;
    }
    setBusyAction('reenter');
    try {
      await snoozeLocationReminder(task.id, 0, 'reenter');

      Alert.alert(
        'Reminder Re-armed',
        "You'll be reminded the next time you arrive at this place.",
        [{ text: 'OK', onPress: () => navigation.goBack() }],
      );
    } catch (error) {
      handleApiError(error, 'Failed to re-arm the place reminder.');
    } finally {
      setBusyAction('');
    }
  };

  // -------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------
  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle="light-content" backgroundColor={colors.heroBg} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.scroll}
      >
        {/* ---------- Alarm hero ---------- */}
        <View style={[styles.hero, { backgroundColor: colors.heroBg }]}>
          <View style={styles.heroIconCircle}>
            <Icon
              name={reAlert ? 'alarm-outline' : 'location'}
              size={50}
              color="#FFFFFF"
            />
          </View>
          <Text style={styles.heroHeadline}>
            {demoTrip ? demoArrivalTitle || 'DEMO TRIP ARRIVAL' : reAlert ? 'PLACE REMINDER' : 'YOU HAVE ARRIVED'}
          </Text>
          <Text style={styles.heroSub}>
            {demoTrip
              ? `The simulated trip entered the ${formatDistance(radiusMeters)} reminder radius for "${taskTitle}".`
              : reAlert
              ? `Your place reminder for "${taskTitle}" is due`
              : shownDistance !== null
              ? `You're ${formatDistance(shownDistance)} from "${taskTitle}"`
              : `You're at the saved place for "${taskTitle}"`}
          </Text>
          {isTimeBased ? (
            <View style={styles.heroBadge}>
              <Icon name="time-outline" size={13} color="#FFFFFF" />
              <Text style={styles.heroBadgeText}>
                {dueTime ? `DUE AT ${dueTime.toUpperCase()}` : 'TIME BASED TASK'}
              </Text>
            </View>
          ) : (
            <View style={styles.heroBadge}>
              <Icon name="infinite-outline" size={13} color="#FFFFFF" />
              <Text style={styles.heroBadgeText}>DO THIS WHEN YOU ARRIVE</Text>
            </View>
          )}
        </View>

        {/* ---------- Map card: the saved place ---------- */}
        {place ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.mapHeader}>
              <View style={[styles.snoozeIcon, { backgroundColor: colors.primarySoft }]}>
                <Icon name="map-outline" size={16} color={colors.primary} />
              </View>
              <View style={styles.snoozeHeaderText}>
                <Text style={[styles.snoozeTitle, { color: colors.text }]}>
                  Saved place
                </Text>
                <Text style={[styles.snoozeSub, { color: colors.muted }]}>
                  {formatCoordinates(place.latitude, place.longitude)}  •  alert within{' '}
                  {formatDistance(radiusMeters)}
                </Text>
              </View>
            </View>

            <View style={styles.mapWrap}>
              {mapHtml ? (
                <WebView
                  ref={webViewRef}
                  originWhitelist={['*']}
                  source={{ html: mapHtml }}
                  style={styles.mapWebView}
                  scrollEnabled={false}
                  javaScriptEnabled
                  domStorageEnabled
                  onLoadEnd={() => setMapReady(true)}
                />
              ) : (
                <View style={styles.mapFallback}>
                  <Icon name="map-outline" size={28} color="#94A3B8" />
                </View>
              )}
            </View>

            {/* Live distance */}
            <View style={styles.placeDistanceRow}>
              <Icon name="walk-outline" size={14} color={colors.primary} />
              <Text style={[styles.placeDistanceText, { color: colors.muted }]}>
                  {demoTrip
                    ? `Demo trip simulated inside this place's radius`
                    : shownDistance !== null
                  ? `You are ${formatDistance(shownDistance)} from this place`
                  : 'Waiting for your location…'}
              </Text>
            </View>

            <View style={styles.mapBtnRow}>
              <TouchableOpacity
                style={[styles.mapBtn, { backgroundColor: colors.primarySoft }]}
                onPress={fitBoth}
                disabled={!mapReady}
                activeOpacity={0.85}
              >
                <Icon name="contract-outline" size={15} color={colors.primary} />
                <Text style={[styles.mapBtnText, { color: colors.primary }]}>
                  SHOW ME & PLACE
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.mapBtn, { backgroundColor: colors.primarySoft }]}
                onPress={openInMaps}
                activeOpacity={0.85}
              >
                <Icon name="open-outline" size={15} color={colors.primary} />
                <Text style={[styles.mapBtnText, { color: colors.primary }]}>
                  OPEN IN MAPS
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}

        {/* ---------- Also near ---------- */}
        {Array.isArray(alsoNear) && alsoNear.length > 0 ? (
          <View style={[styles.card, styles.alsoNearCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Icon name="pin-outline" size={16} color={colors.muted} />
            <Text style={[styles.alsoNearText, { color: colors.muted }]}>
              {alsoNear.length === 1
                ? `1 more task is near you: "${alsoNear[0].title || 'Task'}"`
                : `${alsoNear.length} more tasks are near you`}
            </Text>
          </View>
        ) : null}

        {/* ---------- Task card ---------- */}
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.typeChipRow}>
            <View
              style={[
                styles.typeChip,
                { backgroundColor: isTimeBased ? '#FEF3C7' : '#DCFCE7' },
              ]}
            >
              <Icon
                name={isTimeBased ? 'time-outline' : 'infinite-outline'}
                size={11}
                color={isTimeBased ? '#B45309' : '#15803D'}
              />
              <Text
                style={[
                  styles.typeChipText,
                  { color: isTimeBased ? '#B45309' : '#15803D' },
                ]}
              >
                {isTimeBased ? 'LOCATION + TIME BASED' : 'LOCATION + NON TIME BASED'}
              </Text>
            </View>
          </View>

          <Text style={[styles.taskTitle, { color: colors.text }]}>{taskTitle}</Text>

          {task?.description ? (
            <Text style={[styles.taskDescription, { color: colors.muted }]}>
              {task.description}
            </Text>
          ) : null}

          <View style={styles.metaRow}>
            <Icon name="calendar-outline" size={16} color={colors.primary} />
            <Text style={[styles.metaText, { color: colors.muted }]}>
              {isTimeBased
                ? `${dueDate || 'No date set'}${dueTime ? `  •  ${dueTime}` : ''}`
                : `${dueDate || 'No date set'}  •  Anytime — do this when you arrive`}
            </Text>
          </View>

          {task?.groupName ? (
            <View style={styles.metaRow}>
              <Icon name="people-outline" size={16} color={colors.muted} />
              <Text style={[styles.metaText, { color: colors.muted }]}>
                {task.groupName}
              </Text>
            </View>
          ) : null}

          {task?.createdByName ? (
            <View style={styles.metaRow}>
              <Icon name="person-outline" size={16} color={colors.muted} />
              <Text style={[styles.metaText, { color: colors.muted }]}>
                Created by {task.createdByName}
              </Text>
            </View>
          ) : null}
        </View>

        {/* ---------- Mark as done ---------- */}
        {taskIsDone ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.metaText, { color: colors.success }]}>Task completed.</Text>
          </View>
        ) : demoTrip && !demoCanMarkDone ? (
          <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.metaText, { color: colors.muted }]}>Demo arrival shown. Pick or receive this task to complete it.</Text>
          </View>
        ) : !demoTrip || demoCanMarkDone ? (
          <TouchableOpacity
            style={[styles.doneBtn, { backgroundColor: colors.success }, busy && styles.disabled]}
            onPress={handleMarkDone}
            disabled={busy}
            activeOpacity={0.85}
          >
            {busyAction === 'done' ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <>
                <Icon name="checkmark-circle-outline" size={20} color="#FFFFFF" />
                <Text style={styles.doneBtnText}>MARK AS DONE</Text>
              </>
            )}
          </TouchableOpacity>
        ) : null}

        {/* ---------- Snooze the place reminder ---------- */}
        {!demoTrip ? <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.snoozeHeader}>
            <View style={[styles.snoozeIcon, { backgroundColor: colors.primarySoft }]}>
              <Icon name="alarm-outline" size={16} color={colors.primary} />
            </View>
            <View style={styles.snoozeHeaderText}>
              <Text style={[styles.snoozeTitle, { color: colors.text }]}>
                Snooze place reminder
              </Text>
              <Text style={[styles.snoozeSub, { color: colors.muted }]}>
                Remind me again in…
              </Text>
            </View>
          </View>

          <View style={styles.chipRow}>
            {SNOOZE_OPTIONS.map(minutes => {
              const selected = snoozeMinutes === minutes;
              return (
                <TouchableOpacity
                  key={minutes}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: selected ? colors.primary : colors.primarySoft,
                      borderColor: selected ? colors.primary : 'transparent',
                    },
                  ]}
                  onPress={() => setSnoozeMinutes(minutes)}
                  disabled={busy}
                  activeOpacity={0.85}
                >
                  <Text
                    style={[
                      styles.chipText,
                      { color: selected ? '#FFFFFF' : colors.primary },
                    ]}
                  >
                    {minutes} min
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <TouchableOpacity
            style={[
              styles.snoozeBtn,
              { backgroundColor: colors.primary },
              busy && styles.disabled,
            ]}
            onPress={handleSnooze}
            disabled={busy}
            activeOpacity={0.85}
          >
            {busyAction === 'snooze' ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <>
                <Icon name="alarm-outline" size={19} color="#FFFFFF" />
                <Text style={styles.snoozeBtnText}>
                  SNOOZE FOR {snoozeMinutes} MIN
                </Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.reenterBtn,
              { borderColor: colors.border },
              busy && styles.disabled,
            ]}
            onPress={handleReenter}
            disabled={busy}
            activeOpacity={0.85}
          >
            {busyAction === 'reenter' ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <>
                <Icon name="walk-outline" size={18} color={colors.primary} />
                <Text style={[styles.reenterBtnText, { color: colors.primary }]}>
                  NEXT TIME I ARRIVE
                </Text>
              </>
            )}
          </TouchableOpacity>

          <Text style={[styles.snoozeNote, { color: colors.muted }]}>
            Snoozing only delays the place reminder — the task keeps its
            original {isTimeBased ? 'date and time' : 'date'}.
          </Text>
        </View> : null}

        {/* ---------- Dismiss ---------- */}
        <TouchableOpacity
          style={styles.dismissBtn}
          onPress={() => navigation.goBack()}
          disabled={busy}
          activeOpacity={0.75}
        >
          <Text style={[styles.dismissText, { color: colors.muted }]}>DISMISS</Text>
        </TouchableOpacity>

        <View style={{ height: 20 }} />
      </ScrollView>
    </SafeAreaView>
  );
};

export default LocationReminderAlarmScreen;

// ---------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------
const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  scroll: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8 },

  hero: {
    alignItems: 'center',
    borderRadius: 20,
    paddingVertical: 28,
    paddingHorizontal: 20,
    marginBottom: 14,
  },
  heroIconCircle: {
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  heroHeadline: {
    color: '#FFFFFF',
    fontSize: 23,
    fontWeight: '800',
    letterSpacing: 0.5,
    textAlign: 'center',
    marginBottom: 7,
  },
  heroSub: {
    color: 'rgba(255,255,255,0.92)',
    fontSize: 13.5,
    textAlign: 'center',
  },
  heroBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 12,
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  heroBadgeText: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },

  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 16,
    marginBottom: 14,
  },

  // ---------- Map ----------
  mapHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 12 },
  mapWrap: {
    height: 210,
    borderRadius: 14,
    overflow: 'hidden',
    backgroundColor: '#E8EAED',
  },
  mapWebView: { flex: 1 },
  mapFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#E8EAED',
  },
  placeDistanceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 11,
  },
  placeDistanceText: { fontSize: 12.5, fontWeight: '700' },
  mapBtnRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
  mapBtn: {
    flex: 1,
    minHeight: 40,
    borderRadius: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  mapBtnText: { fontSize: 11, fontWeight: '800', letterSpacing: 0.3 },

  // ---------- Also near ----------
  alsoNearCard: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  alsoNearText: { flex: 1, fontSize: 12.5, fontWeight: '700' },

  // ---------- Task ----------
  typeChipRow: { flexDirection: 'row', marginBottom: 9 },
  typeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  typeChipText: { fontSize: 9, fontWeight: '800', letterSpacing: 0.5 },
  taskTitle: { fontSize: 18, fontWeight: '800', marginBottom: 6 },
  taskDescription: { fontSize: 13, lineHeight: 19, marginBottom: 8 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 },
  metaText: { fontSize: 12.5, fontWeight: '600', flexShrink: 1 },

  // ---------- Buttons ----------
  doneBtn: {
    minHeight: 52,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 14,
  },
  doneBtnText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', letterSpacing: 0.4 },
  disabled: { opacity: 0.65 },

  snoozeHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: 13 },
  snoozeIcon: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  snoozeHeaderText: { flex: 1 },
  snoozeTitle: { fontSize: 14, fontWeight: '800' },
  snoozeSub: { fontSize: 11.5, fontWeight: '600', marginTop: 2 },

  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 13 },
  chip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  chipText: { fontSize: 12, fontWeight: '800' },

  snoozeBtn: {
    minHeight: 50,
    borderRadius: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 10,
  },
  snoozeBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },

  reenterBtn: {
    minHeight: 48,
    borderRadius: 13,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  reenterBtnText: { fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },

  snoozeNote: { fontSize: 11, lineHeight: 16, marginTop: 10, textAlign: 'center' },

  dismissBtn: { paddingVertical: 12, alignItems: 'center' },
  dismissText: { fontSize: 13, fontWeight: '700', letterSpacing: 0.6 },
});
