import { createNavigationContainerRef } from '@react-navigation/native';

/**
 * Lets non-screen code (the geofence watcher, for example) navigate —
 * e.g. tapping "View Task" on an arrival alert.
 */
export const navigationRef = createNavigationContainerRef();

export const navigate = (name, params) => {
  if (navigationRef.isReady()) {
    // Screen routes live inside MainStack, which is nested under the root
    // AuthStack/MainStack navigator. Target the nested route explicitly so
    // notification and geofence events can open it from outside a screen.
    navigationRef.navigate('MainStack', {
      screen: name,
      params,
    });
    return true;
  }

  return false;
};

export const isCurrentRoute = (name, matches = () => true) => {
  if (!navigationRef.isReady()) return false;
  const route = navigationRef.getCurrentRoute();
  return route?.name === name && matches(route.params || {});
};
