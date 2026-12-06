import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

// This file lives at src/components/TemporaryMemberModal.js, so every
// import is exactly ONE level up — the same depth src/components/ContactManager.js
// uses. The previous '../../' paths only resolved by accident of where the
// file happened to be dropped.
import { useTheme } from '../context/ThemeContext';
import { apiClient } from '../utils/apiClient';
import {
  TEMPORARY_WINDOW_HOURS,
  formatExpiry,
} from '../utils/temporaryMembers';

/**
 * AddTemporaryMemberModal
 * -----------------------
 * Bottom-sheet for inviting a temporary group member who is removed
 * automatically after 24 hours.
 *
 * TWO WAYS TO FILL IT IN
 *   1. PICK FROM CONTACTS  (default tab)
 *      Loads GET /User/contacts and lists your saved contacts. Tapping one
 *      fills the name and phone. This is what makes the button usable when
 *      the group screen is opened without a contact already in mind.
 *   2. ENTER MANUALLY
 *      The original blank name + phone form, for a guest who is not saved
 *      as a contact yet.
 *
 * BOTH KINDS OF MEMBER CAN BE ADDED
 *   * A saved contact that belongs to a registered app account is sent with
 *     its userId, so the server adds that real account for 24 hours. They
 *     keep normal member abilities (group tasks, mentions, notifications)
 *     and lose group access when the window closes.
 *   * A guest who has no account is sent as name + phone only.
 *
 * The account is never renamed: for a registered contact the server keeps
 * that user's own display name and phone number.
 *
 * The server is the only source of truth for the expiry instant — this
 * component never computes a countdown of its own. It shows what the API
 * returned, so a phone with a wrong clock cannot show a wrong promise.
 *
 * Props
 *   visible     bool
 *   groupId     number | string        required
 *   groupName   string                 shown in the subtitle
 *   onClose     () => void
 *   onAdded     (member) => void       fired after the server confirms
 */

const NAME_MAX = 150;
const PHONE_MAX = 20;

const AddTemporaryMemberModal = ({ visible, groupId, groupName, onClose, onAdded }) => {
  const { theme, isDark } = useTheme();

  // ---- form ----
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);

  // ---- contacts tab ----
  const [mode, setMode] = useState('contacts'); // 'contacts' | 'manual'
  const [contacts, setContacts] = useState([]);
  const [contactsLoading, setContactsLoading] = useState(false);
  const [contactsError, setContactsError] = useState('');
  const [search, setSearch] = useState('');
  const [pickedId, setPickedId] = useState(null);
  // Non-null when the picked contact belongs to a registered app account.
  const [pickedUserId, setPickedUserId] = useState(null);

  // Guards against a double tap firing two inserts while the first is
  // still in flight (this is how duplicate members used to appear).
  const busy = useRef(false);

  // ------------------------------------------------------------
  // COLOURS — read this before editing
  // ------------------------------------------------------------
  // ThemeContext exposes ONLY these eight tokens:
  //     bg, text, card, bottomNav, activeTab, primaryBtn, headerBox, filterBg
  //
  // It has NO `primary`, `subText`, `border` or `inputBg`. Reading those
  // returns undefined and every `||` fallback silently fires — which is
  // exactly why this sheet previously rendered a blue button on a
  // washed-out grey scrim, with grey-on-grey placeholder text.
  //
  // So: use the tokens that exist, and derive the missing shades from
  // isDark with values chosen against theme.card (#2C2C2C / #EDEDED),
  // not against white.
  // ------------------------------------------------------------
  const text = theme.text || (isDark ? '#FFFFFF' : '#000000');
  const surface = theme.card || (isDark ? '#2C2C2C' : '#EDEDED');

  const muted = isDark ? '#A3A3A3' : '#4B5563';   // legible on card
  const border = isDark ? '#3F3F46' : '#C7D2D9';
  const input = isDark ? '#1E1E1E' : '#FFFFFF';   // sits ON the card
  const primary = isDark ? '#2DD4BF' : '#099D9F'; // app teal, not blue
  const amber = isDark ? '#FCD34D' : '#92400E';
  const accent = isDark ? '#FCD34D' : '#92400E';

  const reset = useCallback(() => {
    setName('');
    setPhone('');
    setSaving(false);
    setMode('contacts');
    setSearch('');
    setPickedId(null);
    setPickedUserId(null);
    setContactsError('');
    busy.current = false;
  }, []);

  // Clear the form whenever the sheet is dismissed, so a cancelled invite
  // never leaks into the next one.
  useEffect(() => {
    if (!visible) {
      reset();
    }
  }, [visible, reset]);

  // ---------------------------------------------------------------
  // Load the saved contacts the first time the sheet is opened.
  // ---------------------------------------------------------------
  const loadContacts = useCallback(async () => {
    setContactsLoading(true);
    setContactsError('');

    try {
      const result = await apiClient('/User/contacts');

      if (!result?.success || !Array.isArray(result.data)) {
        throw new Error(result?.message || 'Contacts could not be loaded.');
      }

      setContacts(
        result.data
          .map(person => ({
            id: person.id,
            name: String(person.name || '').trim(),
            phone: String(person.phone || '').trim(),
            // Non-null => this contact has an app account, which the server
            // needs in order to add the real user rather than a bare phone row.
            accountUserId: person.contactUserId ?? null,
            isRegistered: person.contactUserId != null,
          }))
          .filter(person => person.name || person.phone),
      );
    } catch (error) {
      setContacts([]);
      setContactsError(error?.message || 'Contacts could not be loaded.');
    } finally {
      setContactsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (visible) {
      loadContacts();
    }
  }, [visible, loadContacts]);

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();

    if (!needle) {
      return contacts;
    }

    return contacts.filter(person =>
      `${person.name} ${person.phone}`.toLowerCase().includes(needle),
    );
  }, [contacts, search]);

  // ---------------------------------------------------------------
  // Selecting a contact fills the form. Registered contacts are blocked.
  // ---------------------------------------------------------------
  const pickContact = person => {
    setPickedId(person.id);
    setPickedUserId(person.accountUserId ?? null);
    setName(person.name);
    setPhone(person.phone);
  };

  const canSubmit =
    Boolean(name.trim()) &&
    (pickedUserId != null || phone.replace(/\D/g, '').length >= 7) &&
    Boolean(groupId);

  // ---------------------------------------------------------------
  // Submit
  // ---------------------------------------------------------------
  const submit = async () => {
    if (busy.current) {
      return;
    }

    const cleanName = name.trim();
    const cleanPhone = phone.trim();

    if (!cleanName) {
      Alert.alert('Missing name', 'Enter the guest member’s name, or pick a contact.');
      return;
    }

    // A registered account supplies its own number server-side, so the
    // phone field is only mandatory for a guest.
    if (pickedUserId == null && cleanPhone.replace(/\D/g, '').length < 7) {
      Alert.alert('Invalid phone', 'Enter a valid phone number (at least 7 digits).');
      return;
    }

    if (!groupId) {
      Alert.alert('Group missing', 'Open this screen from a group first.');
      return;
    }

    busy.current = true;
    setSaving(true);

    try {
      // A registered contact carries its account id so the server adds the
      // real user for 24 hours. A guest (or a manually typed name) sends no
      // userId and is stored as a plain external phone member.
      const payload = { name: cleanName, phone: cleanPhone };

      if (pickedUserId != null) {
        payload.userId = pickedUserId;
      }

      const result = await apiClient(
        `/Managment/${encodeURIComponent(groupId)}/members/temporary`,
        {
          method: 'POST',
          body: JSON.stringify(payload),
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
        `${member.name || cleanName} can join the group until ${when}.\n\n`
          + 'They are removed automatically — you do not have to do anything.',
        [{ text: 'Done' }],
      );

      onAdded?.(member);
      onClose?.();
    } catch (error) {
      const message = String(error?.message || '');

      if (message === 'Network request failed') {
        Alert.alert(
          'Connection Error',
          'Unable to reach the server. Check the API is running and BASE_URL is correct.',
        );
      } else {
        // The server already distinguishes "already a member", "group is
        // full", "not your group" — surface its wording verbatim.
        Alert.alert('Could not add temporary member', message || 'Please try again.');
      }
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  // ---------------------------------------------------------------
  // Contact row
  // ---------------------------------------------------------------
  const renderContact = person => {
    const picked = person.id === pickedId;

    return (
      <TouchableOpacity
        key={String(person.id)}
        testID={`temporary-contact-${person.id}`}
        accessibilityRole="button"
        accessibilityState={{ selected: picked }}
        disabled={saving}
        onPress={() => pickContact(person)}
        style={[
          styles.contactRow,
          {
            borderColor: picked ? primary : border,
            backgroundColor: picked ? (isDark ? '#0F3F3E' : '#E7F7F6') : input,
          },
        ]}
      >
        <View
          style={[
            styles.avatar,
            { backgroundColor: isDark ? '#164E4D' : '#D7F1F0' },
          ]}
        >
          <Text style={[styles.initial, { color: primary }]}>
            {String(person.name || person.phone || '?').charAt(0).toUpperCase()}
          </Text>
        </View>

        <View style={styles.contactCopy}>
          <View style={styles.nameRow}>
            <Text style={[styles.contactName, { color: text }]} numberOfLines={1}>
              {person.name || 'Unnamed contact'}
            </Text>

            {person.isRegistered ? (
              <View style={[styles.badge, { borderColor: primary }]}>
                <Text style={[styles.badgeText, { color: primary }]}>APP USER</Text>
              </View>
            ) : null}
          </View>

          <Text style={[styles.contactPhone, { color: muted }]} numberOfLines={1}>
            {person.phone || 'No phone number'}
          </Text>

          {person.isRegistered ? (
            <Text style={[styles.contactNote, { color: muted }]}>
              Joins for {TEMPORARY_WINDOW_HOURS}h, then loses group access
            </Text>
          ) : (
            <Text style={[styles.contactNote, { color: muted }]}>
              External contact — no app account needed
            </Text>
          )}
        </View>

        <Icon
          name={picked ? 'checkmark-circle' : 'ellipse-outline'}
          size={21}
          color={picked ? primary : muted}
        />
      </TouchableOpacity>
    );
  };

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
        <TouchableOpacity
          style={styles.backdropTouch}
          activeOpacity={1}
          onPress={() => {
            if (!saving) {
              onClose?.();
            }
          }}
        />

        <View style={[styles.sheet, { backgroundColor: surface }]}>
          {/* ---------------- header ---------------- */}
          <View style={styles.headerRow}>
            <View style={[styles.iconCircle, { backgroundColor: isDark ? '#3B2F0B' : '#FEF3C7' }]}>
              <Icon name="hourglass-outline" size={20} color="#B45309" />
            </View>

            <View style={styles.headerCopy}>
              <Text style={[styles.title, { color: text }]}>Temporary Member</Text>
              <Text style={[styles.subtitle, { color: muted }]} numberOfLines={1}>
                {groupName
                  ? `Added to ${groupName} for ${TEMPORARY_WINDOW_HOURS} hours`
                  : `For ${TEMPORARY_WINDOW_HOURS} hours`}
              </Text>
            </View>

            <TouchableOpacity
              accessibilityLabel="Close"
              accessibilityRole="button"
              disabled={saving}
              onPress={() => onClose?.()}
              style={styles.closeBtn}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
              <Icon name="close" size={20} color={muted} />
            </TouchableOpacity>
          </View>

          {/* ---------------- explanation ---------------- */}
          <View
            style={[
              styles.notice,
              {
                backgroundColor: isDark ? '#3B2F0B' : '#FFFBEB',
                borderColor: isDark ? '#5A4612' : '#FDE68A',
              },
            ]}
          >
            <Icon name="information-circle-outline" size={16} color="#B45309" />
            <Text style={[styles.noticeText, { color: isDark ? '#FCD34D' : '#92400E' }]}>
              This member is removed from the group automatically after{' '}
              {TEMPORARY_WINDOW_HOURS} hours. You can remove them sooner at any time.
            </Text>
          </View>

          {/* ---------------- mode switch ---------------- */}
          <View style={[styles.tabs, { borderBottomColor: border }]}>
            <TouchableOpacity
              testID="temporary-tab-contacts"
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === 'contacts' }}
              onPress={() => setMode('contacts')}
              style={[
                styles.tab,
                { borderBottomColor: mode === 'contacts' ? primary : 'transparent' },
              ]}
            >
              <Text style={[styles.tabText, { color: mode === 'contacts' ? primary : muted }]}>
                FROM CONTACTS
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              testID="temporary-tab-manual"
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === 'manual' }}
              onPress={() => setMode('manual')}
              style={[
                styles.tab,
                { borderBottomColor: mode === 'manual' ? primary : 'transparent' },
              ]}
            >
              <Text style={[styles.tabText, { color: mode === 'manual' ? primary : muted }]}>
                ENTER MANUALLY
              </Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            style={styles.scroll}
          >
            {mode === 'contacts' ? (
              <>
                <TextInput
                  testID="temporary-contact-search"
                  accessibilityLabel="Search contacts"
                  value={search}
                  onChangeText={setSearch}
                  placeholder="Search contacts"
                  placeholderTextColor={muted}
                  editable={!saving}
                  style={[
                    styles.searchInput,
                    { color: text, borderColor: border, backgroundColor: input },
                  ]}
                />

                {contactsLoading ? (
                  <ActivityIndicator color={primary} style={styles.spinner} />
                ) : null}

                {!contactsLoading && contactsError ? (
                  <View style={styles.errorBox}>
                    <Text style={styles.errorText}>{contactsError}</Text>
                    <TouchableOpacity onPress={loadContacts}>
                      <Text style={[styles.retry, { color: primary }]}>Retry</Text>
                    </TouchableOpacity>
                  </View>
                ) : null}

                {!contactsLoading && !contactsError && shown.length === 0 ? (
                  <Text style={[styles.empty, { color: muted }]}>
                    {contacts.length === 0
                      ? 'No saved contacts yet. Use "Enter manually" below, or add a contact on the Contacts screen.'
                      : 'No contact matches that search.'}
                  </Text>
                ) : null}

                {shown.map(renderContact)}

                {pickedId ? (
                  <Text style={[styles.pickedNote, { color: muted }]}>
                    Selected {name} — the 24 hours start when you tap Add.
                  </Text>
                ) : null}
              </>
            ) : (
              <>
                {/* ---------------- name ---------------- */}
                <Text style={[styles.label, { color: text }]}>Full Name</Text>
                <View style={[styles.inputWrap, { backgroundColor: input, borderColor: border }]}>
                  <Icon name="person-outline" size={17} color={muted} />
                  <TextInput
                    testID="temporary-member-name"
                    accessibilityLabel="Temporary member name"
                    value={name}
                    onChangeText={setName}
                    placeholder="e.g. Ali Raza"
                    placeholderTextColor={muted}
                    maxLength={NAME_MAX}
                    editable={!saving}
                    style={[styles.input, { color: text }]}
                  />
                </View>

                {/* ---------------- phone ---------------- */}
                <Text style={[styles.label, { color: text }]}>Phone Number</Text>
                <View style={[styles.inputWrap, { backgroundColor: input, borderColor: border }]}>
                  <Icon name="call-outline" size={17} color={muted} />
                  <TextInput
                    testID="temporary-member-phone"
                    accessibilityLabel="Temporary member phone number"
                    value={phone}
                    onChangeText={setPhone}
                    placeholder="e.g. 03001234567"
                    placeholderTextColor={muted}
                    keyboardType="phone-pad"
                    maxLength={PHONE_MAX}
                    editable={!saving}
                    style={[styles.input, { color: text }]}
                  />
                </View>
              </>
            )}

            <Text style={[styles.hint, { color: muted }]}>
              {pickedUserId != null
                ? 'This contact has an app account. They join as a normal member for '
                  + `${TEMPORARY_WINDOW_HOURS} hours — able to receive tasks and mentions — `
                  + 'and lose group access when the window closes.'
                : 'Choose a saved contact above, or enter a guest manually. A guest does '
                  + 'not need an app account.'}
            </Text>
          </ScrollView>

          {/* ---------------- actions ---------------- */}
          <View style={styles.actions}>
            <TouchableOpacity
              testID="temporary-member-cancel"
              accessibilityRole="button"
              disabled={saving}
              onPress={() => onClose?.()}
              style={[styles.cancelBtn, { borderColor: border }]}
              activeOpacity={0.8}
            >
              <Text style={[styles.cancelText, { color: text }]}>CANCEL</Text>
            </TouchableOpacity>

            <TouchableOpacity
              testID="temporary-member-submit"
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSubmit || saving }}
              disabled={!canSubmit || saving}
              onPress={submit}
              activeOpacity={0.85}
              style={[
                styles.submitBtn,
                {
                  backgroundColor: primary,
                  opacity: !canSubmit || saving ? 0.55 : 1,
                },
              ]}
            >
              {saving ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <>
                  <Icon name="hourglass-outline" size={16} color="#FFFFFF" />
                  <Text style={styles.submitText}>ADD FOR {TEMPORARY_WINDOW_HOURS}H</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(15,23,42,0.55)',
  },
  backdropTouch: {
    flex: 1,
  },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: Platform.OS === 'ios' ? 28 : 18,
    maxHeight: '88%',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 14,
  },
  iconCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 11,
  },
  headerCopy: {
    flex: 1,
  },
  title: {
    fontSize: 17,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  closeBtn: {
    width: 32,
    height: 32,
    justifyContent: 'center',
    alignItems: 'center',
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    borderWidth: 1,
    borderRadius: 11,
    padding: 11,
    marginBottom: 14,
  },
  noticeText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 17,
    fontWeight: '600',
  },

  // ---- mode switch ----
  tabs: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    marginBottom: 12,
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 11,
    borderBottomWidth: 2,
  },
  tabText: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.3,
  },

  scroll: {
    maxHeight: 320,
  },

  // ---- contacts list ----
  searchInput: {
    minHeight: 42,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 13,
    marginBottom: 12,
  },
  contactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 11,
    padding: 10,
    marginBottom: 8,
  },
  avatar: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: 'center',
    alignItems: 'center',
  },
  initial: {
    fontSize: 15,
    fontWeight: '700',
  },
  contactCopy: {
    flex: 1,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  badge: {
    borderWidth: 1,
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
  badgeText: {
    fontSize: 8.5,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  contactName: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  contactPhone: {
    fontSize: 11.5,
    marginTop: 2,
  },
  contactNote: {
    fontSize: 10.5,
    marginTop: 3,
    fontWeight: '700',
  },
  pickedNote: {
    fontSize: 11,
    marginTop: 6,
    marginBottom: 4,
    fontStyle: 'italic',
  },
  spinner: {
    marginVertical: 18,
  },
  errorBox: {
    padding: 12,
    borderRadius: 9,
    backgroundColor: '#FEF2F2',
    marginBottom: 10,
  },
  errorText: {
    color: '#B91C1C',
    fontSize: 12,
    lineHeight: 18,
  },
  retry: {
    fontWeight: '700',
    paddingTop: 8,
  },
  empty: {
    textAlign: 'center',
    fontSize: 12,
    lineHeight: 18,
    paddingVertical: 20,
    paddingHorizontal: 8,
  },

  // ---- manual form ----
  label: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 7,
    letterSpacing: 0.2,
  },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 12,
    marginBottom: 14,
  },
  input: {
    flex: 1,
    minHeight: 46,
    fontSize: 14,
  },
  hint: {
    fontSize: 11,
    lineHeight: 16,
    marginBottom: 6,
  },
  actions: {
    flexDirection: 'row',
    gap: 11,
    marginTop: 6,
  },
  cancelBtn: {
    flex: 1,
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cancelText: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  submitBtn: {
    flex: 1.6,
    minHeight: 46,
    borderRadius: 12,
    flexDirection: 'row',
    gap: 7,
    justifyContent: 'center',
    alignItems: 'center',
  },
  submitText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
});

export default AddTemporaryMemberModal;
