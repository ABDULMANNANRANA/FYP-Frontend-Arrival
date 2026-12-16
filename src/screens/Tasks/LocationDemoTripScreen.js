import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, StatusBar, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import Icon from '@react-native-vector-icons/ionicons';
import { useTheme } from '../../context/ThemeContext';
import { apiClient } from '../../utils/apiClient';
import { buildOsmMapHtml } from '../../services/osmMap';
import { distanceToTask, taskCoordinates, taskRadiusMeters } from '../../services/location';

const STEPS = 28;
const STEP_MS = 180;

const LocationDemoTripScreen = ({ navigation, route }) => {
  const { theme, isDark } = useTheme();
  const { task = {}, demoCanMarkDone = false, autoCompleteOnArrival = false, demoArrivalTitle } = route?.params || {};
  const taskPlace = taskCoordinates(task);
  const latitude = taskPlace?.latitude;
  const longitude = taskPlace?.longitude;
  const place = useMemo(() => latitude == null || longitude == null || (latitude === 0 && longitude === 0)
    ? null : { latitude, longitude }, [latitude, longitude]);
  const hasPlace = place !== null;
  const radius = taskRadiusMeters(task);
  const [step, setStep] = useState(0);
  const [mapReady, setMapReady] = useState(false);
  const webViewRef = useRef(null);
  const timerRef = useRef(null);
  const navigatedRef = useRef(false);

  const start = useMemo(() => {
    if (!place) return null;
    // Start north of the destination, safely outside its stored geofence.
    return { latitude: place.latitude + (radius * 3.2) / 111320, longitude: place.longitude };
  }, [place, radius]);

  const position = useMemo(() => {
    if (!place || !start) return null;
    const progress = Math.min(1, step / STEPS);
    return {
      latitude: start.latitude + (place.latitude - start.latitude) * progress,
      longitude: start.longitude + (place.longitude - start.longitude) * progress,
    };
  }, [place, start, step]);

  const mapHtml = useMemo(() => place && start ? buildOsmMapHtml({
    latitude: place.latitude,
    longitude: place.longitude,
    radius,
    userLatitude: start.latitude,
    userLongitude: start.longitude,
    readOnly: true,
  }) : null, [place, radius, start]);

  useEffect(() => {
    if (!hasPlace) {
      Alert.alert('Demo trip unavailable', 'This task does not have a valid saved location.', [
        { text: 'OK', onPress: () => navigation.goBack() },
      ]);
    }
  }, [hasPlace, navigation]);

  useEffect(() => {
    if (!mapReady || !position) return;
    webViewRef.current?.injectJavaScript(
      `window.setUser && window.setUser(${position.latitude}, ${position.longitude}); window.fitBoth && window.fitBoth(); true;`,
    );
  }, [mapReady, position]);

  useEffect(() => () => {
    if (timerRef.current) clearInterval(timerRef.current);
  }, []);

  useEffect(() => {
    if (!place || step < STEPS || navigatedRef.current) return;
    const distanceMeters = distanceToTask(place, task);
    if (distanceMeters > radius) return;
    navigatedRef.current = true;
    timerRef.current = setTimeout(async () => {
      let completedTask = task;
      if (autoCompleteOnArrival && demoCanMarkDone && task?.id) {
        try {
          const result = await apiClient(`/Task/${encodeURIComponent(task.id)}/done`, { method: 'POST' });
          if (!result?.success) throw new Error(result?.message || 'The task could not be marked Done.');
          completedTask = { ...task, status: 'Done', isCompleted: true };
        } catch (failure) {
          Alert.alert('Could not complete task', failure?.message || 'The task could not be marked Done.');
        }
      }
      navigation.replace('LocationReminderAlarmScreen', {
        task: completedTask,
        distanceMeters,
        demoTrip: true,
        demoCanMarkDone,
        demoArrivalTitle,
      });
    }, 450);
  }, [autoCompleteOnArrival, demoArrivalTitle, demoCanMarkDone, navigation, place, radius, step, task]);

  const startDemo = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    navigatedRef.current = false;
    setStep(0);
    let current = 0;
    timerRef.current = setInterval(() => {
      current += 1;
      setStep(current);
      if (current >= STEPS && timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    }, STEP_MS);
  }, []);

  useEffect(() => {
    if (mapReady) startDemo();
  }, [mapReady, startDemo]);

  const colors = {
    bg: theme.bg || (isDark ? '#0B1220' : '#EEF3F9'),
    card: theme.card || (isDark ? '#162032' : '#FFFFFF'),
    text: theme.text || (isDark ? '#F1F5F9' : '#0F172A'),
    muted: theme.subText || (isDark ? '#94A3B8' : '#64748B'),
    border: theme.border || '#E2E8F0',
    primary: theme.primary || '#2563EB',
  };
  const progress = Math.round((step / STEPS) * 100);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
      <View style={styles.header}>
        <TouchableOpacity accessibilityLabel="Go back" onPress={() => navigation.goBack()} style={styles.back}>
          <Icon name="arrow-back" size={23} color={colors.text} />
        </TouchableOpacity>
        <Text style={[styles.title, { color: colors.text }]}>Demo trip</Text>
        <View style={styles.back} />
      </View>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[styles.taskTitle, { color: colors.text }]}>{task?.title || 'Location task'}</Text>
        <Text style={[styles.copy, { color: colors.muted }]}>A simulated marker will move into the saved {radius} m radius. This does not use or change your real location.</Text>
        <View style={styles.mapWrap}>
          {mapHtml ? <WebView
            ref={webViewRef}
            originWhitelist={['*']}
            source={{ html: mapHtml }}
            style={styles.map}
            javaScriptEnabled
            domStorageEnabled
            onLoadEnd={() => setMapReady(true)}
          /> : null}
        </View>
        <Text style={[styles.progressText, { color: colors.text }]}>{step === 0 ? 'Ready to start' : step >= STEPS ? 'Entering the saved radius…' : `Demo trip in progress · ${progress}%`}</Text>
        <View style={[styles.progressTrack, { backgroundColor: colors.border }]}>
          <View style={[styles.progressFill, { width: `${progress}%`, backgroundColor: colors.primary }]} />
        </View>
        <TouchableOpacity accessibilityRole="button" testID="run-location-demo-trip" onPress={startDemo} style={[styles.button, { backgroundColor: colors.primary }]}>
          <Icon name="play-circle-outline" size={20} color="#FFFFFF" />
          <Text style={styles.buttonText}>RESTART DEMO TRIP</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: { minHeight: 56, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center' },
  back: { width: 40, alignItems: 'flex-start', justifyContent: 'center' },
  title: { flex: 1, textAlign: 'center', fontSize: 18, fontWeight: '800' },
  card: { flex: 1, margin: 16, padding: 16, borderWidth: 1, borderRadius: 18 },
  taskTitle: { fontSize: 20, fontWeight: '800', marginBottom: 8 },
  copy: { fontSize: 13, lineHeight: 20, marginBottom: 14 },
  mapWrap: { flex: 1, minHeight: 280, overflow: 'hidden', borderRadius: 14, backgroundColor: '#E2E8F0' },
  map: { flex: 1 },
  progressText: { fontSize: 13, fontWeight: '700', marginTop: 16 },
  progressTrack: { height: 8, borderRadius: 6, overflow: 'hidden', marginTop: 9 },
  progressFill: { height: '100%', borderRadius: 6 },
  button: { minHeight: 52, marginTop: 16, borderRadius: 13, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9 },
  buttonText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', letterSpacing: 0.5 },
});

export default LocationDemoTripScreen;
