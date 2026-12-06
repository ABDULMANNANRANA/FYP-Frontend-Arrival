import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Icon from '@react-native-vector-icons/ionicons';

import { useTheme } from '../context/ThemeContext';
import { apiClient } from '../utils/apiClient';
import { TEMPORARY_WINDOW_HOURS, formatExpiry } from '../utils/temporaryMembers';

/**
 * GroupPickerModal + AddTemporaryMemberFromContactModal
 * -----------------------------------------------------
 * Two related exports, both self-contained (no props beyond callbacks), so the
 * Contacts screen does not need to know anything about group state.
 *
 *   1. `GroupPickerModal`   choose WHICH group the guest joins.
 *   2. `AddTemporaryMemberFromContactModal`
 *        opens the form pre-filled from a saved contact, lets the user pick a
 *        different group, and POSTs to the SAME endpoint the group screen uses:
 *
 *            POST /Managment/{groupId}/members/temporary
 *            { "name": "...", "phone": "..." }
 *
 * Nothing about membership changes. The server still decides the 24-hour
 * window, still assigns Role = "Guest", still refuses a phone that is already
 * a live member, still counts the 10-member cap over live members only.
 * The ONLY difference from the group screen is where you start: a contact
 * instead of a group.
 *
 * Design choices
 *   * Uses `apiClient` (the project's own wrapper) rather than raw fetch, so
 *     the token, 401 handling and the { success, message, data } envelope are
 *     handled exactly like the rest of the app.
 *   * Temporary members are ALWAYS external phone contacts. If a contact is a
 *     registered app user, the modal says so and asks you to use the normal
 *     "Add Member" flow instead — granting a registered account a
 *     self-destructing membership would silently revoke their access to their
 *     own tasks after 24 hours.
 *   * The expiry shown comes from the server response, never computed locally,
 *     so a wrong phone clock cannot promise the wrong time.
 */

const NAME_MAX = 150;
const PHONE_MAX = 20;

// ---------------------------------------------------------------
// 1. Shared group picker
// ---------------------------------------------------------------

export const GroupPickerModal = ({ visible, groups, selectedGroupId, onSelect, onClose }) => {
  const { theme, isDark } = useTheme();

  const text = theme.text || '#0F172A';
  const muted = theme.subText || '#64748B';
  const surface = theme.card || '#FFFFFF';
  const border = theme.border || (isDark ? '#334155' : '#DCE5E8');
  const primary = isDark ? '#2DD4BF' : '#099D9F';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: surface, borderColor: border }]}>
          <Text style={[styles.sheetTitle, { color: text }]}>CHOOSE A GROUP</Text>

          <ScrollView style={styles.groupList} keyboardShouldPersistTaps="handled">
            {(groups || []).map(group => {
              const chosen = String(group.id) === String(selectedGroupId);

              return (
                <TouchableOpacity
                  key={String(group.id)}
                  testID={`pick-group-${group.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected: chosen }}
                  onPress={() => {
                    onSelect?.(group);
                    onClose?.();
                  }}
                  style={[
                    styles.groupRow,
                    {
                      borderColor: chosen ? primary : border,
                      backgroundColor: chosen ? (isDark ? '#0F3F3E' : '#E7F7F6') : 'transparent',
                    },
                  ]}
                >
                  <Icon
                    name={chosen ? 'radio-button-on' : 'radio-button-off'}
                    size={20}
                    color={chosen ? primary : muted}
                  />
                  <View style={styles.groupTextWrap}>
                    <Text style={[styles.groupName, { color: text }]} numberOfLines={1}>
                      {group.name || 'Untitled group'}
                    </Text>
                    {group.memberCount != null ? (
                      <Text style={[styles.groupMeta, { color: muted }]}>
                        {group.memberCount} member{group.memberCount === 1 ? '' : 's'}
                      </Text>
                    ) : null}
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          <TouchableOpacity onPress={onClose} style={styles.sheetClose} accessibilityRole="button">
            <Text style={[styles.sheetCloseText, { color: muted }]}>CANCEL</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
};

// ---------------------------------------------------------------
// 2. The add-from-contact form
// ---------------------------------------------------------------

const AddTemporaryMemberFromContactModal = ({
  visible,
  contact,
  groups,
  defaultGroupId,
  onClose,
  onAdded,
}) => {
  const { theme, isDark } = useTheme();

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [groupId, setGroupId] = useState(null);
  const [groupName, setGroupName] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Stops a double tap inserting two members while the first POST is in flight.
  const busy = useRef(false);

  const text = theme.text || '#0F172A';
  const muted = theme.subText || '#64748B';
  const surface = theme.card || '#FFFFFF';
  const border = theme.border || (isDark ? '#334155' : '#DCE5E8');
  const inputBg = theme.inputBg || (isDark ? '#0F172A' : '#F8FAFC');
  const primary = isDark ? '#2DD4BF' : '#099D9F';
  const amber = isDark ? '#FBBF24' : '#B45309';
  const amberBg = isDark ? '#3F351B' : '#FFF7E6';

  // A contact that already belongs to an app account must not be given an
  // expiring membership.
  const isRegisteredContact = Boolean(contact?.contactUserId);

  // ---------------------------------------------------------------
  // Pre-fill whenever a different contact is opened.
  // ---------------------------------------------------------------
  useEffect(() => {
    if (!visible) {
      return;
    }

    setName(String(contact?.name || '').trim());
    setPhone(String(contact?.phone || '').trim());

    const preferred = defaultGroupId != null
      ? (groups || []).find(g => String(g.id) === String(defaultGroupId))
      : null;

    const fallback = (groups || []).length === 1 ? groups[0] : null;
    const chosen = preferred || fallback;

    setGroupId(chosen ? chosen.id : null);
    setGroupName(chosen ? chosen.name || '' : '');

    setSaving(false);
    busy.current = false;
    setPickerOpen(false);
  }, [visible, contact, groups, defaultGroupId]);

  const pickGroup = useCallback(group => {
    setGroupId(group.id);
    setGroupName(group.name || '');
  }, []);

  const digits = phone.replace(/\D/g, '');
  const canSubmit =
    !isRegisteredContact &&
    Boolean(name.trim()) &&
    digits.length >= 7 &&
    digits.length <= PHONE_MAX &&
    Boolean(groupId) &&
    !saving;

  // ---------------------------------------------------------------
  // Submit — identical endpoint and payload to the group screen.
  // ---------------------------------------------------------------
  const submit = async () => {
    if (busy.current) {
      return;
    }

    const cleanName = name.trim();
    const cleanPhone = phone.trim();

    if (!cleanName) {
      Alert.alert('Missing name', 'Enter the guest member’s name.');
      return;
    }

    if (digits.length < 7 || digits.length > PHONE_MAX) {
      Alert.alert('Invalid phone', `Enter a valid phone number (7 to ${PHONE_MAX} digits).`);
      return;
    }

    if (!groupId) {
      Alert.alert(
        'Choose a group',
        (groups || []).length === 0
          ? 'You are not in any group yet. Create a group first.'
          : 'Select which group this temporary member should join.',
      );
      return;
    }

    if (isRegisteredContact) {
      Alert.alert(
        'Use Add Member instead',
        'This contact already has an app account. Temporary membership is only for '
          + 'external contacts who do not have an account — a registered user would lose '
          + 'access to their own tasks when the 24 hours ended.',
      );
      return;
    }

    busy.current = true;
    setSaving(true);

    try {
      const result = await apiClient(
        `/Managment/${encodeURIComponent(groupId)}/members/temporary`,
        {
          method: 'POST',
          body: JSON.stringify({ name: cleanName, phone: cleanPhone }),
        },
      );

      if (!result?.success) {
        throw new Error(result?.message || 'The server did not confirm the change.');
      }

      const member = result.data || {};
      // formatExpiry returns '' when the timestamp cannot be parsed, so fall
      // back to the plain window rather than rendering "until .".
      const when =
        (member.expiresAtUtc && formatExpiry(member.expiresAtUtc)) ||
        `in ${TEMPORARY_WINDOW_HOURS} hours`;

      Alert.alert(
        'Temporary member added',
        `${member.name || cleanName} can join ${groupName || 'the group'} until ${when}.\n\n`
          + 'They are removed automatically — you do not have to do anything.',
        [{ text: 'Done' }],
      );

      onAdded?.(member, { groupId, groupName });
      onClose?.();
    } catch (error) {
      const message = String(error?.message || '');

      if (message === 'Network request failed') {
        Alert.alert(
          'Connection Error',
          'Unable to reach the server. Check the API is running and BASE_URL is correct.',
        );
      } else {
        // The server's own wording is the most useful here — it distinguishes
        // "already a member", "group is full", "not your group", etc.
        Alert.alert('Could not add temporary member', message || 'Please try again.');
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  const firstName = String(contact?.name || 'this contact').trim() || 'this contact';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => {
        if (!saving) {
          onClose?.();
        }
      }}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={[styles.sheet, { backgroundColor: surface, borderColor: border }]}>
          {/* ---------- header ---------- */}
          <View style={styles.sheetHeader}>
            <View style={[styles.amberIcon, { backgroundColor: amberBg }]}>
              <Icon name="hourglass-outline" size={18} color={amber} />
            </View>

            <View style={styles.headerTextWrap}>
              <Text style={[styles.sheetTitle, { color: text }]}>
                ADD TEMPORARY MEMBER
              </Text>
              <Text style={[styles.sheetSubtitle, { color: muted }]}>
                Removed automatically after {TEMPORARY_WINDOW_HOURS} hours
              </Text>
            </View>

            <TouchableOpacity
              accessibilityLabel="Close"
              disabled={saving}
              onPress={() => onClose?.()}
              style={styles.action}
            >
              <Icon name="close" size={22} color={muted} />
            </TouchableOpacity>
          </View>

          <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll}>
            {/* ---------- from-contact banner ---------- */}
            <View style={[styles.fromBanner, { backgroundColor: amberBg, borderColor: amber }]}>
              <Icon name="person-circle-outline" size={16} color={amber} />
              <Text style={[styles.fromText, { color: amber }]} numberOfLines={2}>
                Adding {firstName} from your contacts
              </Text>
            </View>

            {isRegisteredContact ? (
              <View style={[styles.warnBox, { borderColor: amber }]}>
                <Text style={[styles.warnText, { color: amber }]}>
                  {firstName} already has an app account, so they cannot be added as a
                  temporary member. Open their group’s Members screen and use
                  “Add Member” — a registered user would lose access to their own tasks
                  when the 24 hours ended.
                </Text>
              </View>
            ) : null}

            {/* ---------- group ---------- */}
            <Text style={[styles.label, { color: muted }]}>GROUP</Text>

            <TouchableOpacity
              testID="temporary-pick-group"
              accessibilityRole="button"
              accessibilityLabel="Choose group"
              disabled={saving || (groups || []).length === 0}
              onPress={() => setPickerOpen(true)}
              style={[
                styles.select,
                { borderColor: border, backgroundColor: inputBg, opacity: saving ? 0.6 : 1 },
              ]}
            >
              <Icon name="people-outline" size={18} color={groupName ? primary : muted} />
              <Text
                style={[styles.selectText, { color: groupName ? text : muted }]}
                numberOfLines={1}
              >
                {groupName || ((groups || []).length === 0 ? 'No groups yet' : 'Choose a group')}
              </Text>
              <Icon name="chevron-down" size={18} color={muted} />
            </TouchableOpacity>

            {/* ---------- name ---------- */}
            <Text style={[styles.label, { color: muted }]}>NAME</Text>

            <TextInput
              testID="temporary-member-name"
              accessibilityLabel="Temporary member name"
              value={name}
              onChangeText={setName}
              placeholder="Guest name"
              placeholderTextColor={muted}
              maxLength={NAME_MAX}
              editable={!saving}
              style={[styles.input, { color: text, borderColor: border, backgroundColor: inputBg }]}
            />

            {/* ---------- phone ---------- */}
            <Text style={[styles.label, { color: muted }]}>PHONE</Text>

            <TextInput
              testID="temporary-member-phone"
              accessibilityLabel="Temporary member phone number"
              value={phone}
              onChangeText={setPhone}
              placeholder="03xx xxxxxxx"
              placeholderTextColor={muted}
              keyboardType="phone-pad"
              maxLength={32}
              editable={!saving}
              style={[styles.input, { color: text, borderColor: border, backgroundColor: inputBg }]}
            />

            <Text style={[styles.hint, { color: muted }]}>
              This person does not need an app account. They are counted as a normal member
              until the window closes, then removed from the group automatically and any
              unfinished group task they held returns to the group.
            </Text>
          </ScrollView>

          {/* ---------- actions ---------- */}
          <View style={styles.footerRow}>
            <TouchableOpacity
              disabled={saving}
              onPress={() => onClose?.()}
              style={[styles.cancel, { borderColor: border }]}
              accessibilityRole="button"
            >
              <Text style={[styles.cancelText, { color: muted }]}>CANCEL</Text>
            </TouchableOpacity>

            <TouchableOpacity
              testID="temporary-member-submit"
              accessibilityRole="button"
              disabled={!canSubmit}
              onPress={submit}
              style={[
                styles.submit,
                {
                  backgroundColor: isDark ? '#0F766E' : primary,
                  opacity: canSubmit ? 1 : 0.5,
                },
              ]}
            >
              {saving ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <Text style={styles.submitText}>ADD FOR 24 HOURS</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>

      <GroupPickerModal
        visible={pickerOpen}
        groups={groups}
        selectedGroupId={groupId}
        onSelect={pickGroup}
        onClose={() => setPickerOpen(false)}
      />
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15,23,42,0.55)',
    justifyContent: 'center',
    padding: 20,
  },
  sheet: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    maxHeight: '86%',
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 12 },
  headerTextWrap: { flex: 1 },
  sheetTitle: { fontSize: 13, fontWeight: '800', letterSpacing: 0.6 },
  sheetSubtitle: { fontSize: 11, marginTop: 3 },
  amberIcon: { width: 36, height: 36, borderRadius: 18, justifyContent: 'center', alignItems: 'center' },
  action: { padding: 7, minHeight: 40, minWidth: 38, justifyContent: 'center', alignItems: 'center' },
  scroll: { maxHeight: 380 },
  fromBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderWidth: 1,
    borderRadius: 9,
    padding: 10,
    marginBottom: 14,
  },
  fromText: { flex: 1, fontSize: 11, fontWeight: '700', lineHeight: 16 },
  warnBox: { borderWidth: 1, borderRadius: 9, padding: 11, marginBottom: 14 },
  warnText: { fontSize: 11, lineHeight: 17 },
  label: { fontSize: 10, fontWeight: '800', letterSpacing: 0.7, marginBottom: 6, marginTop: 4 },
  select: {
    minHeight: 47,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    marginBottom: 12,
  },
  selectText: { flex: 1, fontSize: 13 },
  input: {
    minHeight: 47,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 12,
    fontSize: 13,
    marginBottom: 12,
  },
  hint: { fontSize: 11, lineHeight: 17, marginBottom: 4 },
  footerRow: { flexDirection: 'row', gap: 10, marginTop: 14 },
  cancel: {
    flex: 1,
    minHeight: 46,
    borderRadius: 23,
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cancelText: { fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
  submit: {
    flex: 2,
    minHeight: 46,
    borderRadius: 23,
    justifyContent: 'center',
    alignItems: 'center',
  },
  submitText: { color: '#FFFFFF', fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },

  // ---- group picker ----
  groupList: { maxHeight: 330 },
  groupRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 11,
    padding: 12,
    marginBottom: 9,
  },
  groupTextWrap: { flex: 1 },
  groupName: { fontSize: 13, fontWeight: '700' },
  groupMeta: { fontSize: 11, marginTop: 3 },
  sheetClose: { paddingVertical: 12, alignItems: 'center' },
  sheetCloseText: { fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
});

export default AddTemporaryMemberFromContactModal;
