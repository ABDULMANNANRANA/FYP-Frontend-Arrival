import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Icon from '@react-native-vector-icons/ionicons';

import { useTheme } from '../../context/ThemeContext';
import { getArrivalStatus, markArrivalTaskDone } from '../../services/groupArrival';
import { apiClient } from '../../utils/apiClient';

const GroupArrivalAlarmScreen = ({ navigation, route }) => {
  const { theme, isDark } = useTheme();
  const { taskId, notificationId, taskTitle, message, isDemo } = route?.params || {};
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState('');

  const colors = useMemo(() => ({
    bg: theme.bg || (isDark ? '#111827' : '#E8EEF4'),
    card: theme.card || (isDark ? '#1F2937' : '#FFFFFF'),
    text: theme.text || (isDark ? '#F9FAFB' : '#111827'),
    muted: isDark ? '#AAB4C0' : '#667085',
    border: isDark ? '#374151' : '#D9E1EA',
    orange: '#C94B08',
    orangeDark: '#A83C05',
    green: '#15803D',
    doneBg: isDark ? '#14532D' : '#DCFCE7',
  }), [theme, isDark]);

  const load = useCallback(async (silent = false) => {
    if (!taskId) {
      setError('This group arrival reminder is missing its task.');
      setLoading(false);
      return;
    }
    if (silent) setRefreshing(true);
    try {
      const result = await getArrivalStatus(taskId);
      if (!result?.success || !result.data) {
        throw new Error(result?.message || 'Arrival status could not be loaded.');
      }
      setStatus(result.data);
      setError('');
    } catch (failure) {
      setError(failure?.message || 'Arrival status could not be loaded.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [taskId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (notificationId != null) {
      apiClient(`/Notification/${encodeURIComponent(notificationId)}/read`, { method: 'PUT' }).catch(() => {});
    }
  }, [notificationId]);

  const handleComplete = async () => {
    if (acting || !allArrived || !isCreator) return;
    setActing(true);
    try {
      const result = await markArrivalTaskDone(taskId);
      if (!result?.success) throw new Error(result?.message || 'Task could not be completed.');
      await load(true);
      Alert.alert(
        'Task completed',
        result.completedUsingDemo
          ? 'The demo arrival task is now Done. Real GPS arrival records were not changed.'
          : 'The group arrival task is now Done.',
        [{ text: 'OK', onPress: () => navigation.goBack() }],
      );
    } catch (failure) {
      Alert.alert('Could not complete task', failure?.message || 'Please try again.');
    } finally {
      setActing(false);
    }
  };

  const allArrived = status?.isComplete === true || status?.demoTrip?.allArrived === true;
  const isCreator = status?.isTaskCreator === true || status?.canReset === true;
  const isDone = String(status?.status || '').toLowerCase() === 'done';
  const arrivedCount = status?.demoTrip?.allArrived
    ? (status.demoTrip.members || []).filter(member => member.hasArrived).length
    : Number(status?.arrivedCount || 0);
  const requiredCount = Number(status?.requiredCount || 0);
  const title = status?.title || taskTitle || 'Group arrival';
  const detail = message || (
    allArrived
      ? `All ${requiredCount} required members have arrived at ${status?.destinationName || 'the destination'}. You can come now.`
      : `${arrivedCount} of ${requiredCount} required members have arrived.`
  );

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: colors.bg }]}>
      <StatusBar barStyle="light-content" backgroundColor={colors.orangeDark} />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={[styles.hero, { backgroundColor: colors.orange }]}>
          <View style={styles.heroIcon}>
            <Icon name="time-outline" size={34} color="#FFFFFF" />
          </View>
          <Text style={styles.heroTitle}>{allArrived ? 'ALL MEMBERS ARRIVED' : 'GROUP ARRIVAL'}</Text>
          <Text style={styles.heroMessage}>{detail}</Text>
        </View>

        <View style={[styles.taskCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.taskTitle, { color: colors.text }]}>{title}</Text>
          <Text style={[styles.taskMessage, { color: colors.muted }]}>{detail}</Text>
          <View style={styles.metaRow}>
            <Icon name="time-outline" size={16} color={colors.orange} />
            <Text style={[styles.metaText, { color: colors.muted }]}>
              {isDemo ? 'Demo arrival' : 'Location arrival'} · {allArrived ? 'All members arrived' : 'Arrival update'}
            </Text>
          </View>
          {status?.destinationName ? (
            <View style={styles.metaRow}>
              <Icon name="location-outline" size={16} color={colors.orange} />
              <Text style={[styles.metaText, { color: colors.muted }]}>
                {status.destinationName}{status.destinationAddress ? ` · ${status.destinationAddress}` : ''}
              </Text>
            </View>
          ) : null}
        </View>

        {loading || refreshing ? (
          <ActivityIndicator size="small" color={colors.orange} style={styles.loader} />
        ) : null}
        {error ? (
          <Text style={[styles.error, { color: colors.orangeDark }]}>{error}</Text>
        ) : null}

        {isCreator && !isDone ? (
          <TouchableOpacity
            onPress={handleComplete}
            disabled={acting || loading || !allArrived}
            activeOpacity={0.85}
            style={[styles.completeButton, (!allArrived || acting || loading) && styles.disabledButton]}
          >
            {acting ? <ActivityIndicator color="#FFFFFF" /> : <Icon name="checkmark-circle-outline" size={21} color="#FFFFFF" />}
            <Text style={styles.completeText}>COMPLETE TASK</Text>
          </TouchableOpacity>
        ) : isDone ? (
          <View style={[styles.doneBadge, { backgroundColor: colors.doneBg }]}>
            <Icon name="checkmark-circle" size={19} color={colors.green} />
            <Text style={[styles.doneText, { color: colors.green }]}>TASK COMPLETED</Text>
          </View>
        ) : null}

        {!allArrived && !error ? (
          <Text style={[styles.waitingText, { color: colors.muted }]}>
            The completion button becomes available when every required member has arrived.
          </Text>
        ) : null}

        <TouchableOpacity
          style={styles.dismissButton}
          onPress={() => navigation.goBack()}
          disabled={acting}
          activeOpacity={0.75}
        >
          <Text style={[styles.dismissText, { color: colors.muted }]}>DISMISS</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  content: { padding: 16, paddingBottom: 24, flexGrow: 1, justifyContent: 'center' },
  hero: { borderRadius: 20, paddingHorizontal: 22, paddingVertical: 24, alignItems: 'center', marginBottom: 14 },
  heroIcon: { width: 58, height: 58, borderRadius: 29, backgroundColor: 'rgba(255,255,255,0.2)', alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  heroTitle: { color: '#FFFFFF', fontSize: 21, fontWeight: '900', letterSpacing: 0.5, marginBottom: 9 },
  heroMessage: { color: '#FFFFFF', fontSize: 14, lineHeight: 20, textAlign: 'center', fontWeight: '600' },
  taskCard: { borderRadius: 18, borderWidth: 1, padding: 17, marginBottom: 14 },
  taskTitle: { fontSize: 17, fontWeight: '850', marginBottom: 7 },
  taskMessage: { fontSize: 13, lineHeight: 19 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 10 },
  metaText: { flex: 1, fontSize: 12, lineHeight: 17 },
  loader: { marginVertical: 10 },
  error: { fontSize: 13, textAlign: 'center', marginVertical: 8 },
  completeButton: { minHeight: 54, borderRadius: 14, backgroundColor: '#009879', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, marginTop: 2 },
  disabledButton: { opacity: 0.5 },
  completeText: { color: '#FFFFFF', fontSize: 14, fontWeight: '900', letterSpacing: 0.4 },
  doneBadge: { minHeight: 50, borderRadius: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 2 },
  doneText: { fontSize: 14, fontWeight: '900' },
  waitingText: { fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 9 },
  dismissButton: { paddingVertical: 16, alignItems: 'center' },
  dismissText: { fontSize: 13, fontWeight: '800', letterSpacing: 0.6 },
});

export default GroupArrivalAlarmScreen;
