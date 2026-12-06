import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import Icon from '@react-native-vector-icons/ionicons';
import { useFocusEffect } from '@react-navigation/native';

import { useTheme } from '../../context/ThemeContext';
import {
  arrivalStateLabel,
  cancelArrival,
  checkInAtTask,
  CHECKIN_ARRIVED,
  CHECKIN_NO_FIX,
  CHECKIN_NO_PERMISSION,
  CHECKIN_OUTSIDE,
  CHECKIN_STOPPED,
  getArrivalStatus,
  groupArrivalMessage,
  lastSeenLabel,
  resetArrival,
  startArrivalTracking,
  STATUS_POLL_MS,
} from '../../services/groupArrival';
import { openAppSettings } from '../../services/location';

/**
 * GroupArrivalScreen
 * ------------------
 * Everything about "has everyone turned up?" for one location-based group
 * task: destination, geofence, per-member arrival, and the creator's final
 * "you can come now" state.
 *
 * HOW IT UPDATES
 *   Polling every 5 s while focused. Polling rather than SignalR on purpose:
 *   the project has no SignalR hub today, and adding one would mean a new
 *   dependency on both sides plus a websocket-reconnect story, for a screen
 *   whose data changes maybe five times in an hour. Polling is proven here,
 *   costs one small GET per open screen, and stops the moment the screen
 *   loses focus. Section 10 of the brief allows exactly this with an
 *   "appropriate interval".
 *
 * WHO POLLS WHAT
 *   A required member ALSO runs a location watcher, because the server needs
 *   their position to move the task forward. The creator does not — they are
 *   not necessarily at the destination, and tracking them would be pointless
 *   and rude.
 *
 * Route params: { taskId, title? }
 */

const GroupArrivalScreen = ({ navigation, route }) => {
  const { theme, isDark } = useTheme();

  const taskId = route?.params?.taskId;

  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [acting, setActing] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [gpsProblem, setGpsProblem] = useState('');

  const tracker = useRef(null);
  const pollTimer = useRef(null);

  // ---------------------------------------------------------------- theme
  // ThemeContext exposes only: bg, text, card, bottomNav, activeTab,
  // primaryBtn, headerBox, filterBg. Everything else is derived, matching
  // the rest of the app.
  const text = theme.text || (isDark ? '#FFFFFF' : '#000000');
  const surface = theme.card || (isDark ? '#2C2C2C' : '#EDEDED');
  const bg = theme.bg || (isDark ? '#1E1E1E' : '#B7C9DB');
  const headerBox = theme.headerBox || (isDark ? '#333333' : '#FFFFFF');
  const muted = isDark ? '#A3A3A3' : '#4B5563';
  const border = isDark ? '#3F3F46' : '#C7D2D9';
  const primary = isDark ? '#2DD4BF' : '#099D9F';
  const green = isDark ? '#4ADE80' : '#15803D';
  const greenBg = isDark ? '#14351F' : '#DCFCE7';
  const amber = isDark ? '#FCD34D' : '#92400E';
  const amberBg = isDark ? '#3B2F0B' : '#FFFBEB';

  // ---------------------------------------------------------------- load

  const load = useCallback(
    async ({ silent = false } = {}) => {
      if (!taskId) {
        setError('This task could not be opened.');
        setLoading(false);
        return;
      }

      try {
        const result = await getArrivalStatus(taskId);

        if (!result?.success || !result.data) {
          throw new Error(result?.message || 'Arrival status could not be loaded.');
        }

        setStatus(result.data);
        setError('');
      } catch (failure) {
        if (!silent) {
          setError(failure?.message || 'Arrival status could not be loaded.');
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [taskId],
  );

  // ---------------------------------------------------------------- tracking
  // Started only when this device's owner is one of the required members.

  const stopTracking = useCallback(() => {
    tracker.current?.stop();
    tracker.current = null;
    setTracking(false);
  }, []);

  // The API reports `isViewerRequired` per viewer, so the app never has to
  // guess — and never starts a watcher for a bystander.
  useEffect(() => {
    if (!status || tracking || !status.isViewerRequired) {
      return;
    }

    tracker.current = startArrivalTracking({
      taskId,
      onUpdate: () => {
        // Any server reply may have changed the group state — refresh.
        load({ silent: true });
      },
      onPermissionDenied: () => {
        setGpsProblem('Location permission is needed to record your arrival.');
      },
      onError: failure => {
        const message = String(failure?.message || '');

        if (/denied|disabled|unavailable|timeout/i.test(message)) {
          setGpsProblem(message);
        }
      },
    });

    setTracking(true);

    return () => stopTracking();
  }, [status?.isViewerRequired, taskId, load, stopTracking]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- polling

  useFocusEffect(
    useCallback(() => {
      load();

      pollTimer.current = setInterval(() => {
        // Silent: a dropped poll must not flash an error over good data.
        load({ silent: true });
      }, STATUS_POLL_MS);

      return () => {
        if (pollTimer.current) {
          clearInterval(pollTimer.current);
          pollTimer.current = null;
        }
        stopTracking();
      };
    }, [load, stopTracking]),
  );

  // ---------------------------------------------------------------- actions

  const confirmReset = () => {
    Alert.alert(
      'Reset arrival tracking?',
      'Everyone will be marked as not arrived and the alert will be re-armed. '
        + 'Use this only if the group needs to do the task again.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reset',
          style: 'destructive',
          onPress: async () => {
            try {
              setActing(true);
              const result = await resetArrival(taskId);

              if (!result?.success) {
                throw new Error(result?.message || 'Reset failed.');
              }

              await load();
            } catch (failure) {
              Alert.alert('Could not reset', failure?.message || 'Please try again.');
            } finally {
              setActing(false);
            }
          },
        },
      ],
    );
  };

  const confirmCancel = () => {
    Alert.alert(
      'Stop tracking?',
      'Members will stop sending their location for this task. The task itself is not deleted.',
      [
        { text: 'Keep tracking', style: 'cancel' },
        {
          text: 'Stop',
          style: 'destructive',
          onPress: async () => {
            try {
              setActing(true);
              const result = await cancelArrival(taskId);

              if (!result?.success) {
                throw new Error(result?.message || 'Could not stop tracking.');
              }

              stopTracking();
              await load();
            } catch (failure) {
              Alert.alert('Could not stop', failure?.message || 'Please try again.');
            } finally {
              setActing(false);
            }
          },
        },
      ],
    );
  };

  // ---------------------------------------------------------------- check-in
  //
  // "I'M HERE" — see checkInAtTask() in services/groupArrival.
  //
  // The server is still the judge. This handler only reads a fresh GPS fix,
  // hands it over, and turns the four possible answers into something the
  // member can act on.
  const handleCheckIn = async () => {
    if (checkingIn) {
      return;
    }

    try {
      setCheckingIn(true);

      const outcome = await checkInAtTask(taskId, status);

      if (outcome.code === CHECKIN_ARRIVED) {
        // No dialog on success — the list updates underneath and the button
        // becomes a green "you're in" pill. A modal would be noise.
        setGpsProblem('');
        await load({ silent: true });
        return;
      }

      if (outcome.code === CHECKIN_OUTSIDE) {
        await load({ silent: true });

        Alert.alert('Not there yet', outcome.message);
        return;
      }

      if (outcome.code === CHECKIN_NO_PERMISSION) {
        setGpsProblem(outcome.message);

        Alert.alert('Location permission needed', outcome.message, [
          { text: 'Not now', style: 'cancel' },
          { text: 'Open settings', onPress: () => Linking.openSettings() },
        ]);
        return;
      }

      if (outcome.code === CHECKIN_NO_FIX) {
        setGpsProblem(outcome.message);
        Alert.alert('No GPS fix', outcome.message);
        return;
      }

      if (outcome.code === CHECKIN_STOPPED) {
        await load();
        Alert.alert('Tracking has ended', outcome.message);
        return;
      }

      // Offline: the fix was read but not delivered.
      Alert.alert('Could not send', outcome.message, [
        { text: 'OK', style: 'cancel' },
        { text: 'Try again', onPress: () => handleCheckIn() },
      ]);
    } finally {
      setCheckingIn(false);
    }
  };

  // ---------------------------------------------------------------- render

  if (loading) {
    return (
      <SafeAreaView style={[styles.screen, { backgroundColor: bg }]}>
        <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={bg} />
        <View style={styles.center}>
          <ActivityIndicator color={primary} size="large" />
        </View>
      </SafeAreaView>
    );
  }

  if (error || !status) {
    return (
      <SafeAreaView style={[styles.screen, { backgroundColor: bg }]}>
        <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={bg} />

        <View style={[styles.header, { borderBottomColor: border }]}>
          <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backBtn}>
            <Icon name="arrow-back" size={24} color={text} />
          </TouchableOpacity>
          <View style={[styles.headerBox, { backgroundColor: headerBox }]}>
            <Text style={[styles.headerText, { color: text }]}>Arrivals</Text>
          </View>
          <View style={styles.backBtn} />
        </View>

        <View style={styles.center}>
          <Icon name="alert-circle-outline" size={40} color={muted} />
          <Text style={[styles.errorText, { color: text }]}>
            {error || 'Arrival status could not be loaded.'}
          </Text>
          <TouchableOpacity
            onPress={() => load()}
            style={[styles.retryBtn, { backgroundColor: primary }]}
          >
            <Text style={styles.retryText}>TRY AGAIN</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const {
    title,
    destinationName,
    destinationAddress,
    geofenceRadiusMeters,
    isTimeBased,
    dueDate,
    dueTime,
    requiredCount,
    arrivedCount,
    remainingCount,
    isComplete,
    members,
    canReset,
    groupArrivalStatus,
    arrivalNotifiedAt,
  } = status;

  const isCancelled = groupArrivalStatus === 'Cancelled';

  // The viewer's own row in the member list, so the check-in card can flip to
  // a green "you're in" state without a second request.
  const viewerRecord = (members || []).find(
    member => Number(member.userId) === Number(status.viewerUserId),
  );
  const viewerArrived = viewerRecord?.hasArrived === true;

  // Only a required member has anything to check in to.
  const showCheckIn = status.isViewerRequired === true;

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={bg} />

      {/* ------------------------------------------------------- header */}
      <View style={[styles.header, { borderBottomColor: border }]}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backBtn}
          accessibilityLabel="Go back"
        >
          <Icon name="arrow-back" size={24} color={text} />
        </TouchableOpacity>

        <View style={[styles.headerBox, { backgroundColor: headerBox }]}>
          <Text style={[styles.headerText, { color: text }]} numberOfLines={1}>
            Arrivals
          </Text>
        </View>

        <TouchableOpacity onPress={() => load()} style={styles.backBtn} accessibilityLabel="Refresh">
          <Icon name="refresh-outline" size={22} color={primary} />
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={false} onRefresh={() => load()} tintColor={primary} />
        }
      >
        {/* --------------------------------------------------- the answer */}
        {isComplete ? (
          <View style={[styles.banner, { backgroundColor: greenBg, borderColor: green }]}>
            <Icon name="checkmark-circle" size={26} color={green} />
            <View style={styles.bannerCopy}>
              <Text style={[styles.bannerTitle, { color: green }]}>
                All Members Have Arrived!
              </Text>
              <Text style={[styles.bannerText, { color: green }]}>
                {groupArrivalMessage(status)}
                {'\n'}You can come now.
              </Text>
              {arrivalNotifiedAt ? (
                <Text style={[styles.bannerMeta, { color: green }]}>
                  Notified {lastSeenLabel(arrivalNotifiedAt)}
                </Text>
              ) : null}
            </View>
          </View>
        ) : (
          <View
            style={[
              styles.banner,
              {
                backgroundColor: isCancelled ? surface : amberBg,
                borderColor: isCancelled ? border : amber,
              },
            ]}
          >
            <Icon
              name={isCancelled ? 'stop-circle-outline' : 'hourglass-outline'}
              size={26}
              color={isCancelled ? muted : amber}
            />
            <View style={styles.bannerCopy}>
              <Text style={[styles.bannerTitle, { color: isCancelled ? muted : amber }]}>
                {arrivalStateLabel(status)}
              </Text>
              <Text style={[styles.bannerText, { color: isCancelled ? muted : amber }]}>
                {isCancelled
                  ? 'Location updates are no longer being accepted for this task.'
                  : `${remainingCount} member${remainingCount === 1 ? '' : 's'} still to arrive.`}
              </Text>
            </View>
          </View>
        )}

        {/* ------------------------------------------------------- counts */}
        <View style={[styles.card, { backgroundColor: surface, borderColor: border }]}>
          <Text style={[styles.title, { color: text }]} numberOfLines={2}>
            {title}
          </Text>

          <View style={styles.detailRow}>
            <Icon name="location-outline" size={15} color={muted} />
            <Text style={[styles.detailText, { color: muted }]}>
              {destinationName || 'Destination'}
              {destinationAddress ? ` — ${destinationAddress}` : ''}
            </Text>
          </View>

          <View style={styles.detailRow}>
            <Icon name="radio-outline" size={15} color={muted} />
            <Text style={[styles.detailText, { color: muted }]}>
              Radius {geofenceRadiusMeters} m
            </Text>
          </View>

          <View style={styles.detailRow}>
            <Icon
              name={isTimeBased ? 'time-outline' : 'calendar-outline'}
              size={15}
              color={muted}
            />
            <Text style={[styles.detailText, { color: muted }]}>
              {isTimeBased
                ? `Time based — ${formatDue(dueDate, dueTime)}`
                : 'Non-time based'}
            </Text>
          </View>

          <View style={[styles.countRow, { borderTopColor: border }]}>
            <View style={styles.countItem}>
              <Text style={[styles.countValue, { color: green }]}>{arrivedCount}</Text>
              <Text style={[styles.countLabel, { color: muted }]}>ARRIVED</Text>
            </View>

            <View style={styles.countItem}>
              <Text style={[styles.countValue, { color: amber }]}>{remainingCount}</Text>
              <Text style={[styles.countLabel, { color: muted }]}>REMAINING</Text>
            </View>

            <View style={styles.countItem}>
              <Text style={[styles.countValue, { color: text }]}>{requiredCount}</Text>
              <Text style={[styles.countLabel, { color: muted }]}>REQUIRED</Text>
            </View>
          </View>
        </View>

        {/* ------------------------------------------------------ GPS note */}
        {gpsProblem ? (
          <View style={[styles.warnCard, { borderColor: amber, backgroundColor: amberBg }]}>
            <Icon name="warning-outline" size={17} color={amber} />
            <View style={styles.warnCopy}>
              <Text style={[styles.warnText, { color: amber }]}>{gpsProblem}</Text>
              <View style={styles.warnLinks}>
                <TouchableOpacity onPress={() => Linking.openSettings()}>
                  <Text style={[styles.warnLink, { color: amber }]}>OPEN SETTINGS</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => openAppSettings()}>
                  <Text style={[styles.warnLink, { color: amber }]}>APP PERMISSIONS</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        ) : null}

        {/* ------------------------------------------------- "I'm here" card */}
        {/* Shown only to members who actually have to turn up. The creator
            who is not on the list never sees it — there is nothing to check
            in to on their own task. */}
        {showCheckIn ? (
          <View style={[styles.checkInCard, { backgroundColor: surface, borderColor: border }]}>
            <View style={styles.checkInHead}>
              <Icon
                name={viewerArrived ? 'checkmark-circle' : 'navigate-circle-outline'}
                size={20}
                color={viewerArrived ? green : primary}
              />
              <Text style={[styles.checkInTitle, { color: text }]}>
                {viewerArrived ? "You're checked in" : 'Have you reached?'}
              </Text>
            </View>

            {viewerArrived ? (
              <Text style={[styles.checkInText, { color: muted }]}>
                {viewerRecord?.arrivedAt
                  ? `Recorded at ${formatClock(viewerRecord.arrivedAt)}. `
                  : 'Your arrival is recorded. '}
                {isComplete
                  ? 'Everyone is here.'
                  : `${remainingCount} member${remainingCount === 1 ? '' : 's'} still to come.`}
              </Text>
            ) : (
              <>
                <Text style={[styles.checkInText, { color: muted }]}>
                  Tap the button when you reach{' '}
                  {destinationName || 'the destination'}. It reads your position
                  once and the server decides whether you are inside the{' '}
                  {geofenceRadiusMeters} m area.
                </Text>

                <TouchableOpacity
                  onPress={handleCheckIn}
                  disabled={checkingIn || isCancelled}
                  activeOpacity={0.85}
                  style={[
                    styles.checkInBtn,
                    {
                      backgroundColor: isCancelled ? surface : primary,
                      borderColor: isCancelled ? border : primary,
                      opacity: checkingIn ? 0.7 : 1,
                    },
                  ]}
                >
                  {checkingIn ? (
                    <ActivityIndicator color="#FFFFFF" size="small" />
                  ) : (
                    <Icon
                      name={isCancelled ? 'stop-circle-outline' : 'location'}
                      size={17}
                      color={isCancelled ? muted : '#FFFFFF'}
                    />
                  )}

                  <Text
                    style={[
                      styles.checkInBtnText,
                      { color: isCancelled ? muted : '#FFFFFF' },
                    ]}
                  >
                    {checkingIn
                      ? 'CHECKING…'
                      : isCancelled
                      ? 'TRACKING STOPPED'
                      : "I'VE REACHED"}
                  </Text>
                </TouchableOpacity>

                <Text style={[styles.checkInHint, { color: muted }]}>
                  Automatic tracking also runs while this screen is open. The
                  button is for when GPS lagged behind you.
                </Text>
              </>
            )}
          </View>
        ) : null}

        {/* --------------------------------------------------- member list */}
        <Text style={[styles.sectionTitle, { color: text }]}>Required members</Text>

        {(members || []).map(member => (
          <View
            key={String(member.id)}
            style={[styles.memberRow, { backgroundColor: surface, borderColor: border }]}
          >
            <View
              style={[
                styles.memberIcon,
                { backgroundColor: member.hasArrived ? greenBg : amberBg },
              ]}
            >
              <Icon
                name={member.hasArrived ? 'checkmark' : 'close'}
                size={16}
                color={member.hasArrived ? green : amber}
              />
            </View>

            <View style={styles.memberCopy}>
              <Text style={[styles.memberName, { color: text }]} numberOfLines={1}>
                {member.name || `Member ${member.userId}`}
              </Text>

              <Text style={[styles.memberMeta, { color: muted }]}>
                {member.hasArrived
                  ? `Arrived${member.arrivedAt ? ` at ${formatClock(member.arrivedAt)}` : ''}`
                  : distanceLabel(member)}
              </Text>

              {!member.hasArrived ? (
                <Text style={[styles.memberMeta, { color: muted }]}>
                  Last seen {lastSeenLabel(member.lastSeenAt)}
                </Text>
              ) : null}
            </View>

            <Text
              style={[
                styles.memberState,
                { color: member.hasArrived ? green : amber },
              ]}
            >
              {member.hasArrived ? 'ARRIVED' : 'NOT YET'}
            </Text>
          </View>
        ))}

        {/* ------------------------------------------------------ actions */}
        {canReset ? (
          <View style={styles.actionRow}>
            <TouchableOpacity
              onPress={confirmReset}
              disabled={acting}
              style={[styles.actionBtn, { borderColor: border, opacity: acting ? 0.5 : 1 }]}
            >
              <Icon name="refresh" size={16} color={text} />
              <Text style={[styles.actionText, { color: text }]}>RESET</Text>
            </TouchableOpacity>

            {!isCancelled ? (
              <TouchableOpacity
                onPress={confirmCancel}
                disabled={acting}
                style={[
                  styles.actionBtn,
                  { borderColor: border, opacity: acting ? 0.5 : 1 },
                ]}
              >
                <Icon name="stop-circle-outline" size={16} color={amber} />
                <Text style={[styles.actionText, { color: amber }]}>STOP TRACKING</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        <Text style={[styles.footnote, { color: muted }]}>
          {status.isViewerRequired
            ? 'Your location is being shared with this task while it is active. '
              + 'It stops automatically when the task is completed or tracking is stopped.'
            : 'Arrival is decided by the server from each member’s reported position.'}
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
};

// ---------------------------------------------------------------- formatting

const formatClock = iso => {
  const parsed = Date.parse(iso);

  return Number.isNaN(parsed)
    ? ''
    : new Date(parsed).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const formatDue = (date, time) => {
  if (!date) {
    return 'no date';
  }

  const datePart = String(date);

  return time ? `${datePart} at ${String(time).slice(0, 5)}` : datePart;
};

const distanceLabel = member => {
  const metres = member?.distanceMeters;

  if (typeof metres !== 'number') {
    return 'No position reported yet';
  }

  return metres < 1000
    ? `${Math.round(metres)} m away`
    : `${(metres / 1000).toFixed(1)} km away`;
};

const styles = StyleSheet.create({
  screen: { flex: 1 },

  checkInCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
    gap: 9,
    marginBottom: 14,
  },
  checkInHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  checkInTitle: { fontSize: 15, fontWeight: '750', flex: 1 },
  checkInText: { fontSize: 12, lineHeight: 17 },
  checkInBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  checkInBtnText: { fontSize: 13, fontWeight: '800', letterSpacing: 0.4 },
  checkInHint: { fontSize: 10, lineHeight: 14 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 14 },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  headerBox: { paddingHorizontal: 16, paddingVertical: 7, borderRadius: 20, maxWidth: '60%' },
  headerText: { fontSize: 15, fontWeight: '800' },

  content: { padding: 15, paddingBottom: 40 },

  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 11,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    marginBottom: 14,
  },
  bannerCopy: { flex: 1 },
  bannerTitle: { fontSize: 14.5, fontWeight: '800', marginBottom: 4 },
  bannerText: { fontSize: 12.5, lineHeight: 19 },
  bannerMeta: { fontSize: 11, marginTop: 6, opacity: 0.85 },

  card: { borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 14 },
  title: { fontSize: 17, fontWeight: '800', marginBottom: 10 },
  detailRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 7 },
  detailText: { fontSize: 12, flex: 1 },

  countRow: {
    flexDirection: 'row',
    borderTopWidth: 1,
    marginTop: 10,
    paddingTop: 12,
  },
  countItem: { flex: 1, alignItems: 'center' },
  countValue: { fontSize: 22, fontWeight: '800' },
  countLabel: { fontSize: 9.5, fontWeight: '800', letterSpacing: 0.6, marginTop: 3 },

  warnCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  warnCopy: { flex: 1 },
  warnText: { fontSize: 11.5, lineHeight: 17 },
  warnLinks: { flexDirection: 'row', gap: 16, marginTop: 9 },
  warnLink: { fontSize: 10.5, fontWeight: '800', letterSpacing: 0.4 },

  sectionTitle: { fontSize: 13, fontWeight: '800', marginBottom: 10, marginTop: 4 },

  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 11,
    marginBottom: 8,
  },
  memberIcon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  memberCopy: { flex: 1 },
  memberName: { fontSize: 13.5, fontWeight: '700' },
  memberMeta: { fontSize: 11, marginTop: 2 },
  memberState: { fontSize: 9.5, fontWeight: '800', letterSpacing: 0.5 },

  actionRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  actionBtn: {
    flex: 1,
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  actionText: { fontSize: 11.5, fontWeight: '800', letterSpacing: 0.4 },

  footnote: { fontSize: 11, lineHeight: 17, marginTop: 16 },

  errorText: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  retryBtn: { paddingHorizontal: 22, paddingVertical: 12, borderRadius: 22 },
  retryText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
});

export default GroupArrivalScreen;
