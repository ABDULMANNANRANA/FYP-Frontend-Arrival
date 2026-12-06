import React, { useCallback, useEffect, useState } from 'react';
import {
  SafeAreaView,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  FlatList,
  ActivityIndicator,
  Alert,
} from 'react-native';

import Icon from '@react-native-vector-icons/ionicons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { BASE_URL } from '../../config/api';

import AddTemporaryMemberModal from '../../components/TemporaryMemberModal';
import {
  TEMPORARY_MEMBER_ICON,
  formatRemaining,
  isMemberVisible,
  isTemporaryMember,
  minutesRemaining,
  temporaryBadgeColors,
} from '../../utils/temporaryMembers';
const GroupMembersScreen = ({ navigation, route }) => {
  const { theme, isDark } = useTheme();

  const groupId = route?.params?.groupId;
  const groupName = route?.params?.groupName || 'Group';

  const [members, setMembers] = useState([]);
  const [totalMembers, setTotalMembers] = useState(0);
  const [loading, setLoading] = useState(true);

  // -------- temporary members (24h) --------
  const [showTemporaryModal, setShowTemporaryModal] = useState(false);
  const [removingId, setRemovingId] = useState(null);

  // One shared clock so every countdown ticks together, once a minute,
  // instead of each card running its own interval.
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(tick);
  }, []);

  // The list re-reads on focus and every 60 s, so an expired guest disappears
  // on its own. This keeps the UI honest in the window between the clock
  // passing and the next refresh.
  const visibleMembers = members.filter(member => isMemberVisible(member, now));
  const openMemberProfile = member => navigation.navigate('ContactProfileScreen', {
    member: {
      id: member.id,
      name: member.name,
      phone: member.phone,
      role: member.role,
      isRegistered: member.isRegistered,
      addedAt: member.addedAt,
    },
    groupId,
    groupName,
  });

  const fetchMembers = useCallback(async (silent = false) => {
    if (!groupId) {
      Alert.alert('Error', 'Group ID is missing.');
      return;
    }

    try {
      if (!silent) setLoading(true);

      const token = await AsyncStorage.getItem('token');

      if (!token) {
        Alert.alert('Session Expired', 'Please login again.');
        return;
      }

      const response = await fetch(
        `${BASE_URL}/Managment/group/${groupId}/members`,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
          },
        }
      );

      const data = await response.json();

      console.log('Group Members API:', data);

      if (response.status === 401) {
        Alert.alert('Session Expired', 'Please login again.');
        return;
      }

      if (!response.ok || !data?.success) {
        throw new Error(
          data?.message || 'Failed to load group members.'
        );
      }

      setMembers(data.data?.members || []);
      setTotalMembers(data.data?.totalMembers || 0);
    } catch (error) {
      console.log('Group Members Error:', error);

      if (!silent) Alert.alert(
        'Error',
        error?.message || 'Failed to load group members.'
      );
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useFocusEffect(
    useCallback(() => {
      fetchMembers();
      const timer = setInterval(() => fetchMembers(true), 60000);
      return () => clearInterval(timer);
    }, [fetchMembers])
  );

  // Removes a temporary member before their 24 hours are up.
  const confirmRemoveTemporary = member => {
    if (removingId) {
      return;
    }

    Alert.alert(
      'Remove temporary member?',
      `${member.name || 'This guest'} will lose access to the group immediately. ` +
        'Any group task they still hold returns to the group.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              setRemovingId(member.id);

              const token = await AsyncStorage.getItem('token');

              if (!token) {
                Alert.alert('Session Expired', 'Please login again.');
                return;
              }

              const response = await fetch(
                `${BASE_URL}/Managment/${groupId}/members/temporary/${member.id}`,
                {
                  method: 'DELETE',
                  headers: {
                    Accept: 'application/json',
                    Authorization: `Bearer ${token}`,
                  },
                }
              );

              let data = null;

              try {
                data = await response.json();
              } catch (parseError) {
                data = null;
              }

              if (response.status === 401) {
                Alert.alert('Session Expired', 'Please login again.');
                return;
              }

              if (!response.ok || !data?.success) {
                Alert.alert(
                  'Could not remove member',
                  data?.message || `Request failed with status ${response.status}.`
                );
                return;
              }

              await fetchMembers(true);
            } catch (error) {
              console.log('Remove temporary member error:', error);
              Alert.alert('Error', error?.message || 'Could not remove the member.');
            } finally {
              setRemovingId(null);
            }
          },
        },
      ]
    );
  };

  const renderMember = ({ item }) => {
    const displayName =
      item.name ||
      `${item.firstName || ''} ${item.lastName || ''}`.trim() ||
      'Unknown Member';

    const firstLetter = displayName.charAt(0).toUpperCase();

    return (
      <TouchableOpacity
        testID={`member-card-${item.id}`}
        accessibilityRole="button"
        accessibilityLabel={`View ${displayName} profile`}
        activeOpacity={0.75}
        onPress={() => openMemberProfile(item)}
        style={[
          styles.memberCard,
          { backgroundColor: theme.card },
        ]}
      >
        <View style={styles.avatar}>
          <Text style={styles.avatarText}>
            {firstLetter}
          </Text>
        </View>

        <View style={styles.memberInfo}>
          <Text
            style={[
              styles.memberName,
              { color: theme.text },
            ]}
          >
            {displayName}
          </Text>

          {item.email ? (
            <View style={styles.detailRow}>
              <Icon
                name="mail-outline"
                size={15}
                color={theme.text}
              />
              <Text
                style={[
                  styles.detailText,
                  { color: theme.text },
                ]}
              >
                {item.email}
              </Text>
            </View>
          ) : null}

          {item.phone ? (
            <View style={styles.detailRow}>
              <Icon
                name="call-outline"
                size={15}
                color={theme.text}
              />
              <Text
                style={[
                  styles.detailText,
                  { color: theme.text },
                ]}
              >
                {item.phone}
              </Text>
            </View>
          ) : null}

          {isTemporaryMember(item) && item.expiresAtUtc ? (
            (() => {
              const tone = temporaryBadgeColors(item.expiresAtUtc, isDark, now);

              const urgent = minutesRemaining(item.expiresAtUtc, now) <= 60;

              return (
                <View
                  style={[
                    styles.temporaryBadge,
                    {
                      backgroundColor: tone.background,
                      borderColor: tone.border,
                    },
                  ]}
                >
                  <Icon
                    name={TEMPORARY_MEMBER_ICON}
                    size={12}
                    color={tone.text}
                  />
                  <Text style={[styles.temporaryBadgeText, { color: tone.text }]}>
                    Temporary · {formatRemaining(item.expiresAtUtc, now)}
                  </Text>
                  {urgent ? (
                    <View style={[styles.urgentDot, { backgroundColor: tone.text }]} />
                  ) : null}
                </View>
              );
            })()
          ) : null}

          <View style={styles.badgeRow}>
            <View style={styles.roleBadge}>
              <Text style={styles.roleText}>
                {item.role || 'Member'}
              </Text>
            </View>

            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor: item.isRegistered
                    ? '#E8F5E9'
                    : '#FFF3E0',
                },
              ]}
            >
              <Text
                style={[
                  styles.statusText,
                  {
                    color: item.isRegistered
                      ? '#2E7D32'
                      : '#EF6C00',
                  },
                ]}
              >
                {item.isRegistered
                  ? 'Registered'
                  : 'External'}
              </Text>
            </View>
          </View>

          <View style={styles.editRow}>
            <Icon
              name="create-outline"
              size={13}
              color={isDark ? '#2DD4BF' : '#099D9F'}
            />
            <Text
              style={[
                styles.editText,
                { color: isDark ? '#2DD4BF' : '#099D9F' },
              ]}
            >
              Tap to view profile
            </Text>
          </View>
        </View>

        {isTemporaryMember(item) ? (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={`Remove temporary member ${displayName}`}
            disabled={removingId === item.id}
            onPress={event => {
              event?.stopPropagation?.();
              confirmRemoveTemporary(item);
            }}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            style={styles.tempRemoveBtn}
          >
            {removingId === item.id ? (
              <ActivityIndicator size="small" color="#EF4444" />
            ) : (
              <Icon name="close-circle-outline" size={20} color="#EF4444" />
            )}
          </TouchableOpacity>
        ) : (
          <Icon
            name="chevron-forward"
            size={20}
            color={isDark ? '#94A3B8' : '#94A3B8'}
            style={styles.chevron}
          />
        )}
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView
      style={[
        styles.container,
        { backgroundColor: theme.bg },
      ]}
    >
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backButton}
        >
          <Icon
            name="arrow-back"
            size={23}
            color={theme.text}
          />
        </TouchableOpacity>

        <View style={styles.headerTitleContainer}>
          <Text
            style={[
              styles.headerTitle,
              { color: theme.text },
            ]}
          >
            Group Members
          </Text>

          <Text
            style={[
              styles.groupName,
              { color: theme.text },
            ]}
          >
            {groupName}
          </Text>
        </View>

        <View style={styles.headerCount}>
          <Text style={styles.headerCountText}>
            {totalMembers}
          </Text>
        </View>
      </View>

      {/* ================= ADD TEMPORARY MEMBER (24 HOURS) ================= */}
      <TouchableOpacity
        testID="add-temporary-member"
        accessibilityRole="button"
        accessibilityLabel="Add a temporary member who is removed after 24 hours"
        activeOpacity={0.85}
        onPress={() => setShowTemporaryModal(true)}
        style={[styles.addTemporaryBtn, { backgroundColor: '#B45309' }]}
      >
        <View style={styles.addTemporaryIcon}>
          <Icon name="hourglass-outline" size={18} color="#FFFFFF" />
        </View>

        <View style={styles.addTemporaryCopy}>
          <Text style={styles.addTemporaryTitle}>Add Temporary Member</Text>
          <Text style={styles.addTemporarySub}>
            Automatically removed after 24 hours
          </Text>
        </View>

        <Icon name="add" size={22} color="#FFFFFF" />
      </TouchableOpacity>

      {visibleMembers.some(isTemporaryMember) ? (
        <View style={styles.tempSummary}>
          <Icon name="hourglass-outline" size={13} color="#B45309" />
          <Text style={[styles.tempSummaryText, { color: theme.text }]}>
            {visibleMembers.filter(isTemporaryMember).length} temporary member
            {visibleMembers.filter(isTemporaryMember).length === 1 ? '' : 's'} in this group
          </Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.loadingContainer}>
          <ActivityIndicator
            size="large"
            color={theme.text}
          />
          <Text
            style={[
              styles.loadingText,
              { color: theme.text },
            ]}
          >
            Loading members...
          </Text>
        </View>
      ) : members.length === 0 ? (
        <View style={styles.emptyContainer}>
          <Icon
            name="people-outline"
            size={55}
            color={theme.text}
          />

          <Text
            style={[
              styles.emptyTitle,
              { color: theme.text },
            ]}
          >
            No Members
          </Text>

          <Text
            style={[
              styles.emptyText,
              { color: theme.text },
            ]}
          >
            This group does not have any members.
          </Text>
        </View>
      ) : (
        <FlatList
          data={members}
          keyExtractor={(item, index) =>
            String(item.id || item.userId || index)
          }
          renderItem={renderMember}
          contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false}
        />
      )}

      <AddTemporaryMemberModal
        visible={showTemporaryModal}
        groupId={groupId}
        groupName={groupName}
        onClose={() => setShowTemporaryModal(false)}
        onAdded={() => {
          // Re-read from the server so the new row arrives with the expiry
          // the API chose, never a locally guessed one.
          fetchMembers(true);
        }}
      />
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  addTemporaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    marginHorizontal: 15,
    marginTop: 14,
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderRadius: 14,
    shadowColor: '#B45309',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },

  addTemporaryIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.22)',
    justifyContent: 'center',
    alignItems: 'center',
  },

  addTemporaryCopy: {
    flex: 1,
  },

  addTemporaryTitle: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '800',
    letterSpacing: 0.2,
  },

  addTemporarySub: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 11,
    marginTop: 2,
    fontWeight: '600',
  },

  tempSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: 15,
    marginTop: 10,
  },

  tempSummaryText: {
    fontSize: 11.5,
    fontWeight: '700',
    opacity: 0.75,
  },

  temporaryBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 5,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 9,
    paddingVertical: 4,
    marginTop: 7,
  },

  temporaryBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.2,
  },

  urgentDot: {
    width: 5,
    height: 5,
    borderRadius: 3,
  },

  tempRemoveBtn: {
    width: 34,
    height: 34,
    justifyContent: 'center',
    alignItems: 'center',
  },
  container: {
    flex: 1,
  },

  header: {
    minHeight: 70,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    borderBottomColor: '#DADADA',
  },

  backButton: {
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'flex-start',
  },

  headerTitleContainer: {
    flex: 1,
  },

  headerTitle: {
    fontSize: 19,
    fontWeight: '700',
  },

  groupName: {
    fontSize: 13,
    marginTop: 2,
    opacity: 0.7,
  },

  headerCount: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#6ED3E8',
    justifyContent: 'center',
    alignItems: 'center',
  },

  headerCountText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },

  list: {
    padding: 15,
    paddingBottom: 30,
  },

  memberCard: {
    flexDirection: 'row',
    padding: 15,
    borderRadius: 14,
    marginBottom: 12,
    elevation: 2,
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: {
      width: 0,
      height: 2,
    },
  },

  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: '#6ED3E8',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 13,
  },

  avatarText: {
    color: '#FFFFFF',
    fontSize: 21,
    fontWeight: '800',
  },

  memberInfo: {
    flex: 1,
  },

  memberName: {
    fontSize: 17,
    fontWeight: '700',
    marginBottom: 5,
  },

  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 3,
  },

  detailText: {
    fontSize: 13,
    marginLeft: 7,
    opacity: 0.8,
  },

  badgeRow: {
    flexDirection: 'row',
    marginTop: 8,
  },

  roleBadge: {
    backgroundColor: '#E3F2FD',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
    marginRight: 7,
  },

  roleText: {
    color: '#1565C0',
    fontSize: 11,
    fontWeight: '700',
  },

  statusBadge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
  },

  statusText: {
    fontSize: 11,
    fontWeight: '700',
  },

  editRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 10,
  },

  editText: {
    fontSize: 11,
    fontWeight: '700',
    marginLeft: 5,
  },

  chevron: {
    alignSelf: 'center',
    marginLeft: 4,
  },

  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },

  loadingText: {
    marginTop: 10,
    fontSize: 14,
  },

  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 30,
  },

  emptyTitle: {
    fontSize: 19,
    fontWeight: '700',
    marginTop: 15,
  },

  emptyText: {
    fontSize: 14,
    textAlign: 'center',
    marginTop: 7,
    opacity: 0.7,
  },
});

export default GroupMembersScreen;





































































// import React, { useCallback, useState } from 'react';
// import {
//   SafeAreaView,
//   View,
//   Text,
//   StyleSheet,
//   TouchableOpacity,
//   FlatList,
//   ActivityIndicator,
//   Alert,
// } from 'react-native';

// import Icon from '@react-native-vector-icons/ionicons';
// import AsyncStorage from '@react-native-async-storage/async-storage';
// import { useFocusEffect } from '@react-navigation/native';
// import { useTheme } from '../../context/ThemeContext';
// import { BASE_URL } from '../../config/api';

// const GroupMembersScreen = ({ navigation, route }) => {
//   const { theme, isDark } = useTheme();

//   const groupId = route?.params?.groupId;
//   const groupName = route?.params?.groupName || 'Group';

//   const [members, setMembers] = useState([]);
//   const [totalMembers, setTotalMembers] = useState(0);
//   const [loading, setLoading] = useState(true);
//   const openMemberProfile = member => navigation.navigate('ContactProfileScreen', {
//     member: {
//       id: member.id,
//       name: member.name,
//       phone: member.phone,
//       role: member.role,
//       isRegistered: member.isRegistered,
//       addedAt: member.addedAt,
//     },
//     groupId,
//     groupName,
//   });

//   const fetchMembers = useCallback(async (silent = false) => {
//     if (!groupId) {
//       Alert.alert('Error', 'Group ID is missing.');
//       return;
//     }

//     try {
//       if (!silent) setLoading(true);

//       const token = await AsyncStorage.getItem('token');

//       if (!token) {
//         Alert.alert('Session Expired', 'Please login again.');
//         return;
//       }

//       const response = await fetch(
//         `${BASE_URL}/Managment/group/${groupId}/members`,
//         {
//           method: 'GET',
//           headers: {
//             Accept: 'application/json',
//             Authorization: `Bearer ${token}`,
//           },
//         }
//       );

//       const data = await response.json();

//       console.log('Group Members API:', data);

//       if (response.status === 401) {
//         Alert.alert('Session Expired', 'Please login again.');
//         return;
//       }

//       if (!response.ok || !data?.success) {
//         throw new Error(
//           data?.message || 'Failed to load group members.'
//         );
//       }

//       setMembers(data.data?.members || []);
//       setTotalMembers(data.data?.totalMembers || 0);
//     } catch (error) {
//       console.log('Group Members Error:', error);

//       if (!silent) Alert.alert(
//         'Error',
//         error?.message || 'Failed to load group members.'
//       );
//     } finally {
//       setLoading(false);
//     }
//   }, [groupId]);

//   useFocusEffect(
//     useCallback(() => {
//       fetchMembers();
//       const timer = setInterval(() => fetchMembers(true), 60000);
//       return () => clearInterval(timer);
//     }, [fetchMembers])
//   );

//   const renderMember = ({ item }) => {
//     const displayName =
//       item.name ||
//       `${item.firstName || ''} ${item.lastName || ''}`.trim() ||
//       'Unknown Member';

//     const firstLetter = displayName.charAt(0).toUpperCase();

//     return (
//       <TouchableOpacity
//         testID={`member-card-${item.id}`}
//         accessibilityRole="button"
//         accessibilityLabel={`View ${displayName} profile`}
//         activeOpacity={0.75}
//         onPress={() => openMemberProfile(item)}
//         style={[
//           styles.memberCard,
//           { backgroundColor: theme.card },
//         ]}
//       >
//         <View style={styles.avatar}>
//           <Text style={styles.avatarText}>
//             {firstLetter}
//           </Text>
//         </View>

//         <View style={styles.memberInfo}>
//           <Text
//             style={[
//               styles.memberName,
//               { color: theme.text },
//             ]}
//           >
//             {displayName}
//           </Text>

//           {item.email ? (
//             <View style={styles.detailRow}>
//               <Icon
//                 name="mail-outline"
//                 size={15}
//                 color={theme.text}
//               />
//               <Text
//                 style={[
//                   styles.detailText,
//                   { color: theme.text },
//                 ]}
//               >
//                 {item.email}
//               </Text>
//             </View>
//           ) : null}

//           {item.phone ? (
//             <View style={styles.detailRow}>
//               <Icon
//                 name="call-outline"
//                 size={15}
//                 color={theme.text}
//               />
//               <Text
//                 style={[
//                   styles.detailText,
//                   { color: theme.text },
//                 ]}
//               >
//                 {item.phone}
//               </Text>
//             </View>
//           ) : null}

//           {item.isTemporary && item.expiresAtUtc ? (
//             <Text style={styles.temporaryText}>
//               Temporary · expires {new Date(item.expiresAtUtc).toLocaleString()}
//             </Text>
//           ) : null}

//           <View style={styles.badgeRow}>
//             <View style={styles.roleBadge}>
//               <Text style={styles.roleText}>
//                 {item.role || 'Member'}
//               </Text>
//             </View>

//             <View
//               style={[
//                 styles.statusBadge,
//                 {
//                   backgroundColor: item.isRegistered
//                     ? '#E8F5E9'
//                     : '#FFF3E0',
//                 },
//               ]}
//             >
//               <Text
//                 style={[
//                   styles.statusText,
//                   {
//                     color: item.isRegistered
//                       ? '#2E7D32'
//                       : '#EF6C00',
//                   },
//                 ]}
//               >
//                 {item.isRegistered
//                   ? 'Registered'
//                   : 'External'}
//               </Text>
//             </View>
//           </View>

//           <View style={styles.editRow}>
//             <Icon
//               name="create-outline"
//               size={13}
//               color={isDark ? '#2DD4BF' : '#099D9F'}
//             />
//             <Text
//               style={[
//                 styles.editText,
//                 { color: isDark ? '#2DD4BF' : '#099D9F' },
//               ]}
//             >
//               Tap to view profile
//             </Text>
//           </View>
//         </View>

//         <Icon
//           name="chevron-forward"
//           size={20}
//           color={isDark ? '#94A3B8' : '#94A3B8'}
//           style={styles.chevron}
//         />
//       </TouchableOpacity>
//     );
//   };

//   return (
//     <SafeAreaView
//       style={[
//         styles.container,
//         { backgroundColor: theme.bg },
//       ]}
//     >
//       <View style={styles.header}>
//         <TouchableOpacity
//           onPress={() => navigation.goBack()}
//           style={styles.backButton}
//         >
//           <Icon
//             name="arrow-back"
//             size={23}
//             color={theme.text}
//           />
//         </TouchableOpacity>

//         <View style={styles.headerTitleContainer}>
//           <Text
//             style={[
//               styles.headerTitle,
//               { color: theme.text },
//             ]}
//           >
//             Group Members
//           </Text>

//           <Text
//             style={[
//               styles.groupName,
//               { color: theme.text },
//             ]}
//           >
//             {groupName}
//           </Text>
//         </View>

//         <View style={styles.headerCount}>
//           <Text style={styles.headerCountText}>
//             {totalMembers}
//           </Text>
//         </View>
//       </View>

//       {loading ? (
//         <View style={styles.loadingContainer}>
//           <ActivityIndicator
//             size="large"
//             color={theme.text}
//           />
//           <Text
//             style={[
//               styles.loadingText,
//               { color: theme.text },
//             ]}
//           >
//             Loading members...
//           </Text>
//         </View>
//       ) : members.length === 0 ? (
//         <View style={styles.emptyContainer}>
//           <Icon
//             name="people-outline"
//             size={55}
//             color={theme.text}
//           />

//           <Text
//             style={[
//               styles.emptyTitle,
//               { color: theme.text },
//             ]}
//           >
//             No Members
//           </Text>

//           <Text
//             style={[
//               styles.emptyText,
//               { color: theme.text },
//             ]}
//           >
//             This group does not have any members.
//           </Text>
//         </View>
//       ) : (
//         <FlatList
//           data={members}
//           keyExtractor={(item, index) =>
//             String(item.id || item.userId || index)
//           }
//           renderItem={renderMember}
//           contentContainerStyle={styles.list}
//           showsVerticalScrollIndicator={false}
//         />
//       )}
//     </SafeAreaView>
//   );
// };

// const styles = StyleSheet.create({
//   temporaryText: { color: '#B45309', fontSize: 12, fontWeight: '600', marginTop: 6 },
//   container: {
//     flex: 1,
//   },

//   header: {
//     minHeight: 70,
//     flexDirection: 'row',
//     alignItems: 'center',
//     paddingHorizontal: 16,
//     borderBottomWidth: 1,
//     borderBottomColor: '#DADADA',
//   },

//   backButton: {
//     width: 40,
//     height: 40,
//     justifyContent: 'center',
//     alignItems: 'flex-start',
//   },

//   headerTitleContainer: {
//     flex: 1,
//   },

//   headerTitle: {
//     fontSize: 19,
//     fontWeight: '700',
//   },

//   groupName: {
//     fontSize: 13,
//     marginTop: 2,
//     opacity: 0.7,
//   },

//   headerCount: {
//     width: 38,
//     height: 38,
//     borderRadius: 19,
//     backgroundColor: '#6ED3E8',
//     justifyContent: 'center',
//     alignItems: 'center',
//   },

//   headerCountText: {
//     color: '#FFFFFF',
//     fontSize: 15,
//     fontWeight: '800',
//   },

//   list: {
//     padding: 15,
//     paddingBottom: 30,
//   },

//   memberCard: {
//     flexDirection: 'row',
//     padding: 15,
//     borderRadius: 14,
//     marginBottom: 12,
//     elevation: 2,
//     shadowOpacity: 0.08,
//     shadowRadius: 4,
//     shadowOffset: {
//       width: 0,
//       height: 2,
//     },
//   },

//   avatar: {
//     width: 52,
//     height: 52,
//     borderRadius: 26,
//     backgroundColor: '#6ED3E8',
//     justifyContent: 'center',
//     alignItems: 'center',
//     marginRight: 13,
//   },

//   avatarText: {
//     color: '#FFFFFF',
//     fontSize: 21,
//     fontWeight: '800',
//   },

//   memberInfo: {
//     flex: 1,
//   },

//   memberName: {
//     fontSize: 17,
//     fontWeight: '700',
//     marginBottom: 5,
//   },

//   detailRow: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     marginTop: 3,
//   },

//   detailText: {
//     fontSize: 13,
//     marginLeft: 7,
//     opacity: 0.8,
//   },

//   badgeRow: {
//     flexDirection: 'row',
//     marginTop: 8,
//   },

//   roleBadge: {
//     backgroundColor: '#E3F2FD',
//     paddingHorizontal: 9,
//     paddingVertical: 4,
//     borderRadius: 10,
//     marginRight: 7,
//   },

//   roleText: {
//     color: '#1565C0',
//     fontSize: 11,
//     fontWeight: '700',
//   },

//   statusBadge: {
//     paddingHorizontal: 9,
//     paddingVertical: 4,
//     borderRadius: 10,
//   },

//   statusText: {
//     fontSize: 11,
//     fontWeight: '700',
//   },

//   editRow: {
//     flexDirection: 'row',
//     alignItems: 'center',
//     marginTop: 10,
//   },

//   editText: {
//     fontSize: 11,
//     fontWeight: '700',
//     marginLeft: 5,
//   },

//   chevron: {
//     alignSelf: 'center',
//     marginLeft: 4,
//   },

//   loadingContainer: {
//     flex: 1,
//     justifyContent: 'center',
//     alignItems: 'center',
//   },

//   loadingText: {
//     marginTop: 10,
//     fontSize: 14,
//   },

//   emptyContainer: {
//     flex: 1,
//     justifyContent: 'center',
//     alignItems: 'center',
//     padding: 30,
//   },

//   emptyTitle: {
//     fontSize: 19,
//     fontWeight: '700',
//     marginTop: 15,
//   },

//   emptyText: {
//     fontSize: 14,
//     textAlign: 'center',
//     marginTop: 7,
//     opacity: 0.7,
//   },
// });

// export default GroupMembersScreen;




















// // import React, { useCallback, useState } from 'react';
// // import {
// //   SafeAreaView,
// //   View,
// //   Text,
// //   StyleSheet,
// //   TouchableOpacity,
// //   FlatList,
// //   ActivityIndicator,
// //   Alert,
// // } from 'react-native';

// // import Icon from '@react-native-vector-icons/ionicons';
// // import AsyncStorage from '@react-native-async-storage/async-storage';
// // import { useFocusEffect } from '@react-navigation/native';
// // import { useTheme } from '../../context/ThemeContext';
// // import { BASE_URL } from '../../config/api';

// // const GroupMembersScreen = ({ navigation, route }) => {
// //   const { theme, isDark } = useTheme();

// //   const groupId = route?.params?.groupId;
// //   const groupName = route?.params?.groupName || 'Group';

// //   const [members, setMembers] = useState([]);
// //   const [totalMembers, setTotalMembers] = useState(0);
// //   const [loading, setLoading] = useState(true);
// //   const openMemberProfile = member => navigation.navigate('ContactProfileScreen', {
// //     member: {
// //       id: member.id,
// //       name: member.name,
// //       phone: member.phone,
// //       role: member.role,
// //       isRegistered: member.isRegistered,
// //       addedAt: member.addedAt,
// //     },
// //     groupId,
// //     groupName,
// //   });

// //   const fetchMembers = useCallback(async () => {
// //     if (!groupId) {
// //       Alert.alert('Error', 'Group ID is missing.');
// //       return;
// //     }

// //     try {
// //       setLoading(true);

// //       const token = await AsyncStorage.getItem('token');

// //       if (!token) {
// //         Alert.alert('Session Expired', 'Please login again.');
// //         return;
// //       }

// //       const response = await fetch(
// //         `${BASE_URL}/Managment/group/${groupId}/members`,
// //         {
// //           method: 'GET',
// //           headers: {
// //             Accept: 'application/json',
// //             Authorization: `Bearer ${token}`,
// //           },
// //         }
// //       );

// //       const data = await response.json();

// //       console.log('Group Members API:', data);

// //       if (response.status === 401) {
// //         Alert.alert('Session Expired', 'Please login again.');
// //         return;
// //       }

// //       if (!response.ok || !data?.success) {
// //         throw new Error(
// //           data?.message || 'Failed to load group members.'
// //         );
// //       }

// //       setMembers(data.data?.members || []);
// //       setTotalMembers(data.data?.totalMembers || 0);
// //     } catch (error) {
// //       console.log('Group Members Error:', error);

// //       Alert.alert(
// //         'Error',
// //         error?.message || 'Failed to load group members.'
// //       );
// //     } finally {
// //       setLoading(false);
// //     }
// //   }, [groupId]);

// //   useFocusEffect(
// //     useCallback(() => {
// //       fetchMembers();
// //     }, [fetchMembers])
// //   );

// //   const renderMember = ({ item }) => {
// //     const displayName =
// //       item.name ||
// //       `${item.firstName || ''} ${item.lastName || ''}`.trim() ||
// //       'Unknown Member';

// //     const firstLetter = displayName.charAt(0).toUpperCase();

// //     return (
// //       <TouchableOpacity
// //         testID={`member-card-${item.id}`}
// //         accessibilityRole="button"
// //         accessibilityLabel={`View ${displayName} profile`}
// //         activeOpacity={0.75}
// //         onPress={() => openMemberProfile(item)}
// //         style={[
// //           styles.memberCard,
// //           { backgroundColor: theme.card },
// //         ]}
// //       >
// //         <View style={styles.avatar}>
// //           <Text style={styles.avatarText}>
// //             {firstLetter}
// //           </Text>
// //         </View>

// //         <View style={styles.memberInfo}>
// //           <Text
// //             style={[
// //               styles.memberName,
// //               { color: theme.text },
// //             ]}
// //           >
// //             {displayName}
// //           </Text>

// //           {item.email ? (
// //             <View style={styles.detailRow}>
// //               <Icon
// //                 name="mail-outline"
// //                 size={15}
// //                 color={theme.text}
// //               />
// //               <Text
// //                 style={[
// //                   styles.detailText,
// //                   { color: theme.text },
// //                 ]}
// //               >
// //                 {item.email}
// //               </Text>
// //             </View>
// //           ) : null}

// //           {item.phone ? (
// //             <View style={styles.detailRow}>
// //               <Icon
// //                 name="call-outline"
// //                 size={15}
// //                 color={theme.text}
// //               />
// //               <Text
// //                 style={[
// //                   styles.detailText,
// //                   { color: theme.text },
// //                 ]}
// //               >
// //                 {item.phone}
// //               </Text>
// //             </View>
// //           ) : null}

// //           <View style={styles.badgeRow}>
// //             <View style={styles.roleBadge}>
// //               <Text style={styles.roleText}>
// //                 {item.role || 'Member'}
// //               </Text>
// //             </View>

// //             <View
// //               style={[
// //                 styles.statusBadge,
// //                 {
// //                   backgroundColor: item.isRegistered
// //                     ? '#E8F5E9'
// //                     : '#FFF3E0',
// //                 },
// //               ]}
// //             >
// //               <Text
// //                 style={[
// //                   styles.statusText,
// //                   {
// //                     color: item.isRegistered
// //                       ? '#2E7D32'
// //                       : '#EF6C00',
// //                   },
// //                 ]}
// //               >
// //                 {item.isRegistered
// //                   ? 'Registered'
// //                   : 'External'}
// //               </Text>
// //             </View>
// //           </View>

// //           <View style={styles.editRow}>
// //             <Icon
// //               name="create-outline"
// //               size={13}
// //               color={isDark ? '#2DD4BF' : '#099D9F'}
// //             />
// //             <Text
// //               style={[
// //                 styles.editText,
// //                 { color: isDark ? '#2DD4BF' : '#099D9F' },
// //               ]}
// //             >
// //               Tap to view profile
// //             </Text>
// //           </View>
// //         </View>

// //         <Icon
// //           name="chevron-forward"
// //           size={20}
// //           color={isDark ? '#94A3B8' : '#94A3B8'}
// //           style={styles.chevron}
// //         />
// //       </TouchableOpacity>
// //     );
// //   };

// //   return (
// //     <SafeAreaView
// //       style={[
// //         styles.container,
// //         { backgroundColor: theme.bg },
// //       ]}
// //     >
// //       <View style={styles.header}>
// //         <TouchableOpacity
// //           onPress={() => navigation.goBack()}
// //           style={styles.backButton}
// //         >
// //           <Icon
// //             name="arrow-back"
// //             size={23}
// //             color={theme.text}
// //           />
// //         </TouchableOpacity>

// //         <View style={styles.headerTitleContainer}>
// //           <Text
// //             style={[
// //               styles.headerTitle,
// //               { color: theme.text },
// //             ]}
// //           >
// //             Group Members
// //           </Text>

// //           <Text
// //             style={[
// //               styles.groupName,
// //               { color: theme.text },
// //             ]}
// //           >
// //             {groupName}
// //           </Text>
// //         </View>

// //         <View style={styles.headerCount}>
// //           <Text style={styles.headerCountText}>
// //             {totalMembers}
// //           </Text>
// //         </View>
// //       </View>

// //       {loading ? (
// //         <View style={styles.loadingContainer}>
// //           <ActivityIndicator
// //             size="large"
// //             color={theme.text}
// //           />
// //           <Text
// //             style={[
// //               styles.loadingText,
// //               { color: theme.text },
// //             ]}
// //           >
// //             Loading members...
// //           </Text>
// //         </View>
// //       ) : members.length === 0 ? (
// //         <View style={styles.emptyContainer}>
// //           <Icon
// //             name="people-outline"
// //             size={55}
// //             color={theme.text}
// //           />

// //           <Text
// //             style={[
// //               styles.emptyTitle,
// //               { color: theme.text },
// //             ]}
// //           >
// //             No Members
// //           </Text>

// //           <Text
// //             style={[
// //               styles.emptyText,
// //               { color: theme.text },
// //             ]}
// //           >
// //             This group does not have any members.
// //           </Text>
// //         </View>
// //       ) : (
// //         <FlatList
// //           data={members}
// //           keyExtractor={(item, index) =>
// //             String(item.id || item.userId || index)
// //           }
// //           renderItem={renderMember}
// //           contentContainerStyle={styles.list}
// //           showsVerticalScrollIndicator={false}
// //         />
// //       )}
// //     </SafeAreaView>
// //   );
// // };

// // const styles = StyleSheet.create({
// //   container: {
// //     flex: 1,
// //   },

// //   header: {
// //     minHeight: 70,
// //     flexDirection: 'row',
// //     alignItems: 'center',
// //     paddingHorizontal: 16,
// //     borderBottomWidth: 1,
// //     borderBottomColor: '#DADADA',
// //   },

// //   backButton: {
// //     width: 40,
// //     height: 40,
// //     justifyContent: 'center',
// //     alignItems: 'flex-start',
// //   },

// //   headerTitleContainer: {
// //     flex: 1,
// //   },

// //   headerTitle: {
// //     fontSize: 19,
// //     fontWeight: '700',
// //   },

// //   groupName: {
// //     fontSize: 13,
// //     marginTop: 2,
// //     opacity: 0.7,
// //   },

// //   headerCount: {
// //     width: 38,
// //     height: 38,
// //     borderRadius: 19,
// //     backgroundColor: '#6ED3E8',
// //     justifyContent: 'center',
// //     alignItems: 'center',
// //   },

// //   headerCountText: {
// //     color: '#FFFFFF',
// //     fontSize: 15,
// //     fontWeight: '800',
// //   },

// //   list: {
// //     padding: 15,
// //     paddingBottom: 30,
// //   },

// //   memberCard: {
// //     flexDirection: 'row',
// //     padding: 15,
// //     borderRadius: 14,
// //     marginBottom: 12,
// //     elevation: 2,
// //     shadowOpacity: 0.08,
// //     shadowRadius: 4,
// //     shadowOffset: {
// //       width: 0,
// //       height: 2,
// //     },
// //   },

// //   avatar: {
// //     width: 52,
// //     height: 52,
// //     borderRadius: 26,
// //     backgroundColor: '#6ED3E8',
// //     justifyContent: 'center',
// //     alignItems: 'center',
// //     marginRight: 13,
// //   },

// //   avatarText: {
// //     color: '#FFFFFF',
// //     fontSize: 21,
// //     fontWeight: '800',
// //   },

// //   memberInfo: {
// //     flex: 1,
// //   },

// //   memberName: {
// //     fontSize: 17,
// //     fontWeight: '700',
// //     marginBottom: 5,
// //   },

// //   detailRow: {
// //     flexDirection: 'row',
// //     alignItems: 'center',
// //     marginTop: 3,
// //   },

// //   detailText: {
// //     fontSize: 13,
// //     marginLeft: 7,
// //     opacity: 0.8,
// //   },

// //   badgeRow: {
// //     flexDirection: 'row',
// //     marginTop: 8,
// //   },

// //   roleBadge: {
// //     backgroundColor: '#E3F2FD',
// //     paddingHorizontal: 9,
// //     paddingVertical: 4,
// //     borderRadius: 10,
// //     marginRight: 7,
// //   },

// //   roleText: {
// //     color: '#1565C0',
// //     fontSize: 11,
// //     fontWeight: '700',
// //   },

// //   statusBadge: {
// //     paddingHorizontal: 9,
// //     paddingVertical: 4,
// //     borderRadius: 10,
// //   },

// //   statusText: {
// //     fontSize: 11,
// //     fontWeight: '700',
// //   },

// //   editRow: {
// //     flexDirection: 'row',
// //     alignItems: 'center',
// //     marginTop: 10,
// //   },

// //   editText: {
// //     fontSize: 11,
// //     fontWeight: '700',
// //     marginLeft: 5,
// //   },

// //   chevron: {
// //     alignSelf: 'center',
// //     marginLeft: 4,
// //   },

// //   loadingContainer: {
// //     flex: 1,
// //     justifyContent: 'center',
// //     alignItems: 'center',
// //   },

// //   loadingText: {
// //     marginTop: 10,
// //     fontSize: 14,
// //   },

// //   emptyContainer: {
// //     flex: 1,
// //     justifyContent: 'center',
// //     alignItems: 'center',
// //     padding: 30,
// //   },

// //   emptyTitle: {
// //     fontSize: 19,
// //     fontWeight: '700',
// //     marginTop: 15,
// //   },

// //   emptyText: {
// //     fontSize: 14,
// //     textAlign: 'center',
// //     marginTop: 7,
// //     opacity: 0.7,
// //   },
// // });

// // export default GroupMembersScreen;
