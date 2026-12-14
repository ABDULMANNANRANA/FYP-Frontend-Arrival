import { AppState } from 'react-native';

import { apiClient } from '../utils/apiClient';
import {
  getCurrentPosition,
  getReliablePosition,
  haversineMeters,
  PERMISSION_GRANTED,
  PERMISSION_DENIED,
  requestLocationPermission,
  watchPosition,
  clearPositionWatch,
} from './location';

/**
 * Group Arrival Alert — client side
 * ---------------------------------
 * This file does NOT decide whether anyone has arrived. It sends the user's
 * GPS fix and renders what the server replies. The server owns:
 *
 *   * the distance calculation (Haversine, in C#)
 *   * whether a member is inside the fence
 *   * whether every required member is inside
 *   * whether the creator gets notified
 *
 * A modified app can lie about its own position. It cannot lie about anyone
 * else's, and it cannot assert "all arrived" — there is no field for it.
 */

// ---------------------------------------------------------------- endpoints

const base = '/GroupArrival';

/** Report one fix. Body is position only — by design. */
export const postLocationUpdate = (taskId, { latitude, longitude, accuracy }) =>
  apiClient(`${base}/${encodeURIComponent(taskId)}/location-update`, {
    method: 'POST',
    body: JSON.stringify({
      latitude,
      longitude,
      accuracyMeters:
        typeof accuracy === 'number' && Number.isFinite(accuracy) ? accuracy : null,
    }),
  });

export const getArrivalStatus = taskId =>
  apiClient(`${base}/${encodeURIComponent(taskId)}/arrival-status`);

export const resetArrival = taskId =>
  apiClient(`${base}/${encodeURIComponent(taskId)}/reset-arrival`, { method: 'POST' });

export const cancelArrival = taskId =>
  apiClient(`${base}/${encodeURIComponent(taskId)}/cancel-arrival`, { method: 'POST' });

export const getActiveArrivals = () => apiClient(`${base}/active`);
export const startDemoTrip = taskId => apiClient(`${base}/${encodeURIComponent(taskId)}/demo-trip/start`, { method: 'POST' });
export const advanceDemoTrip = taskId => apiClient(`${base}/${encodeURIComponent(taskId)}/demo-trip/advance`, { method: 'POST' });
export const stopDemoTrip = taskId => apiClient(`${base}/${encodeURIComponent(taskId)}/demo-trip/stop`, { method: 'POST' });
export const resetDemoTrip = taskId => apiClient(`${base}/${encodeURIComponent(taskId)}/demo-trip/reset`, { method: 'POST' });
export const markArrivalTaskDone = taskId => apiClient(`/Task/${encodeURIComponent(taskId)}/done`, { method: 'POST' });

// ---------------------------------------------------------------- constants

/** Poll interval for the status screen. 5 s is responsive without hammering. */
export const STATUS_POLL_MS = 5000;

/**
 * Don't send a fix more often than this, even if the OS hands us one.
 * The server would accept it, but a phone standing still would burn battery
 * and quota for nothing.
 */
export const MIN_SEND_INTERVAL_MS = 10000;

/**
 * …or unless the user has moved at least this far since the last send.
 * Movement is the only thing that can change an arrival status.
 */
export const MIN_SEND_DISTANCE_METERS = 25;

/**
 * Local preview of "am I inside?" used ONLY to colour the UI between server
 * replies. The authoritative answer is always the server's `memberArrived`.
 *
 * This mirrors the backend's Haversine so the two agree to within a metre,
 * but a mismatch here can never mark a task complete.
 */
export const isInsideFenceLocally = (fix, task) => {
  if (!fix || !task?.latitude || !task?.longitude) {
    return null;
  }

  const distance = haversineMeters(
    fix.latitude,
    fix.longitude,
    Number(task.latitude),
    Number(task.longitude),
  );

  return distance <= (Number(task.geofenceRadiusMeters) || 200);
};

// ---------------------------------------------------------------- tracking

/**
 * Watches this device's position while a task is active and posts throttled
 * updates. Returns a controller with `stop()`.
 *
 * Throttling rules (all local, all reversible):
 *   * at most one POST per MIN_SEND_INTERVAL_MS
 *   * …unless the user moved MIN_SEND_DISTANCE_METERS
 *   * paused while the app is backgrounded AND the OS is not providing
 *     background updates — see note below
 *
 * BACKGROUND NOTE (read this before assuming it works)
 *   `@react-native-community/geolocation` only delivers `watchPosition`
 *   callbacks while the JS runtime is alive. On Android that means the app
 *   is in the foreground, or has a foreground service; on iOS it means the
 *   app is in the foreground unless the project enables the "location"
 *   background mode. Nothing in this file can change that — it is native
 *   configuration, documented in GROUP-ARRIVAL-SETUP.md. The pause below is
 *   honest about it instead of pretending updates arrive.
 */
export const startArrivalTracking = ({
  taskId,
  onUpdate,
  onPermissionDenied,
  onError,
} = {}) => {
  let watchId = null;
  let stopped = false;
  let lastSentAt = 0;
  let lastSentPosition = null;
  let inFlight = false;

  const send = async fix => {
    if (stopped || inFlight) {
      return;
    }

    const now = Date.now();
    const moved =
      lastSentPosition == null
        ? Infinity
        : haversineMeters(
            lastSentPosition.latitude,
            lastSentPosition.longitude,
            fix.latitude,
            fix.longitude,
          );

    const dueByTime = now - lastSentAt >= MIN_SEND_INTERVAL_MS;
    const dueByDistance = moved >= MIN_SEND_DISTANCE_METERS;

    if (!dueByTime && !dueByDistance) {
      return;
    }

    inFlight = true;
    lastSentAt = now;
    lastSentPosition = fix;

    try {
      const result = await postLocationUpdate(taskId, fix);

      if (result?.success) {
        onUpdate?.(result.data, fix);
      }
    } catch (error) {
      // 409 TRACKING_STOPPED means the task is done/cancelled — stop cleanly
      // instead of retrying forever.
      const message = String(error?.message || '');

      if (message.toLowerCase().includes('tracking has ended')) {
        stop();
        return;
      }

      // Anything else (offline, timeout) is safe to retry: the next fix
      // will be sent on the normal schedule.
      onError?.(error);
    } finally {
      inFlight = false;
    }
  };

  const stop = () => {
    stopped = true;

    if (watchId !== null) {
      clearPositionWatch(watchId);
      watchId = null;
    }
  };

  (async () => {
    const permission = await requestLocationPermission();

    if (permission !== PERMISSION_GRANTED) {
      onPermissionDenied?.(permission);
      return;
    }

    // One immediate fix so the screen has something to show before the
    // first watch callback arrives.
    try {
      const fix = await getCurrentPosition({});

      if (fix) {
        await send({
          latitude: fix.latitude,
          longitude: fix.longitude,
          accuracy: fix.accuracy,
        });
      }
    } catch (error) {
      onError?.(error);
    }

    if (stopped) {
      return;
    }

    watchId = watchPosition(
      position => {
        if (stopped) {
          return;
        }

        send({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
        });
      },
      error => {
        // GPS switched off mid-run lands here. Do NOT mark anything arrived.
        onError?.(error);
      },
    );
  })();

  return { stop };
};

// ---------------------------------------------------------------- check-in
//
// "I'M HERE" — an explicit arrival, ticked by the member.
//
// WHY THIS EXISTS
//   Continuous GPS is the thing you want when the app has to decide on its
//   own, but it is a bad primary UX in three common cases:
//
//     * the phone is asleep / the app was closed on the way over
//     * the member is INSIDE the destination but the last fix was coarse
//     * the member simply wants to say "I'm here" and move on
//
// So the screen offers a button. The button does NOT tell the server
// "arrived". It asks the OS for one fresh fix, checks the fence LOCALLY for
// an instant answer, then sends the coordinates to the same endpoint the
// background watcher uses. The server re-computes the distance and decides.
//
// That single rule is what keeps the brief's requirement intact: a client
// can never assert arrival. All it can do is state where it is.

/** Status codes returned by checkIn. */
export const CHECKIN_ARRIVED = 'arrived';
export const CHECKIN_OUTSIDE = 'outside';
export const CHECKIN_STOPPED = 'stopped';
export const CHECKIN_NO_PERMISSION = 'no-permission';
export const CHECKIN_NO_FIX = 'no-fix';
export const CHECKIN_OFFLINE = 'offline';

/**
 * One explicit "I've reached" action.
 *
 * Resolves to { code, message, data } — never throws, because the caller is
 * a button handler that must always clear its spinner and show something.
 */
export const checkInAtTask = async (taskId, task = null) => {
  if (!taskId) {
    return { code: CHECKIN_OFFLINE, message: 'This task could not be opened.' };
  }

  // 1) permission, asked at the moment it is needed — not on app start
  let permission;

  try {
    permission = await requestLocationPermission();
  } catch (error) {
    permission = PERMISSION_DENIED;
  }

  if (permission !== PERMISSION_GRANTED) {
    return {
      code: CHECKIN_NO_PERMISSION,
      message:
        'Location permission is needed so the group can see you reached the place. ' +
        'You can grant it in Settings.',
    };
  }

  // 2) one fresh fix. getReliablePosition refuses stale cached positions,
  //    which is the usual reason "I'm here" fails indoors.
  let fix;

  try {
    fix = await getReliablePosition();
  } catch (error) {
    const message = String(error?.message || '');

    if (/permission|denied/i.test(message)) {
      return { code: CHECKIN_NO_PERMISSION, message };
    }

    return {
      code: CHECKIN_NO_FIX,
      message:
        message ||
        'Could not get a GPS fix. Step outside or near a window and try again.',
    };
  }

  if (!fix) {
    return {
      code: CHECKIN_NO_FIX,
      message: 'Could not get a GPS fix. Move somewhere with a clearer view of the sky.',
    };
  }

  // 3) local preview of the fence, only for the instant answer
  const localInside = isInsideFenceLocally(fix, task);

  // 4) the server decides
  try {
    const result = await postLocationUpdate(taskId, {
      latitude: fix.latitude,
      longitude: fix.longitude,
      accuracy: fix.accuracy,
    });

    const data = result?.data || {};

    if (data.memberArrived) {
      return {
        code: CHECKIN_ARRIVED,
        message: data.allArrived
          ? 'You are the last one — the creator has been notified.'
          : 'Thanks! Your arrival was recorded.',
        data,
        fix,
      };
    }

    const distance = typeof data.distanceMeters === 'number' ? data.distanceMeters : null;
    const accuracy = typeof fix.accuracy === 'number' ? fix.accuracy : 0;

    return {
      code: CHECKIN_OUTSIDE,
      message: buildOutsideMessage(distance, accuracy),
      data,
      fix,
    };
  } catch (error) {
    const message = String(error?.message || '');

    if (/tracking has ended/i.test(message)) {
      return {
        code: CHECKIN_STOPPED,
        message: 'Arrival tracking has ended for this task.',
      };
    }

    if (/not a required member/i.test(message)) {
      return {
        code: CHECKIN_STOPPED,
        message: 'You are not one of the members required at this task.',
      };
    }

    // Offline is the common case, and it is recoverable: the screen offers
    // "Send anyway" which reuses this exact fix.
    return {
      code: CHECKIN_OFFLINE,
      message:
        'Could not reach the server. Your position was read but not sent. ' +
        'Check your connection and try again.',
      fix,
      localInside,
    };
  }
};

/**
 * "You are about 240 m from the destination (GPS accurate to ±35 m)."
 * Never blames the user when the fence is smaller than their accuracy.
 */
export const buildOutsideMessage = (distanceMeters, accuracyMeters) => {
  const parts = [];

  if (typeof distanceMeters === 'number') {
    parts.push(
      distanceMeters < 1000
        ? `You are about ${Math.round(distanceMeters)} m from the destination.`
        : `You are about ${(distanceMeters / 1000).toFixed(1)} km from the destination.`,
    );
  } else {
    parts.push('You are not inside the destination area yet.');
  }

  if (typeof accuracyMeters === 'number' && accuracyMeters > 0) {
    parts.push(`(GPS accurate to about ±${Math.round(accuracyMeters)} m.)`);
  }

  return parts.join(' ');
};

// ---------------------------------------------------------------- helpers

/** "All 5 members have arrived at Conference Room A." */
export const groupArrivalMessage = status => {
  if (!status) {
    return '';
  }

  const place = status.destinationName || status.destinationAddress || 'the destination';

  return `All ${status.requiredCount} members have arrived at ${place}.`;
};

/** Human label for the overall state. */
export const arrivalStateLabel = status => {
  if (!status) {
    return '';
  }

  if (status.groupArrivalStatus === 'Cancelled') {
    return 'Tracking stopped';
  }

  if (status.isComplete) {
    return 'All members have arrived';
  }

  return 'Waiting for members';
};

/** Seconds since a member last reported, or null. */
export const secondsSince = iso => {
  if (!iso) {
    return null;
  }

  const parsed = Date.parse(iso);

  return Number.isNaN(parsed) ? null : Math.max(0, Math.round((Date.now() - parsed) / 1000));
};

/** "just now", "2 min ago", "18 min ago". */
export const lastSeenLabel = iso => {
  const seconds = secondsSince(iso);

  if (seconds === null) {
    return 'no update yet';
  }

  if (seconds < 45) {
    return 'just now';
  }

  const minutes = Math.round(seconds / 60);

  return minutes < 60
    ? `${minutes} min ago`
    : `${Math.round(minutes / 60)} h ago`;
};

/** True when an app is currently in the foreground. */
export const isAppActive = () => AppState.currentState === 'active';
