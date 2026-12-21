import * as ImagePicker from "expo-image-picker";
import { Feather } from "@expo/vector-icons";
import { useEvent } from "expo";
import { File, Paths } from "expo-file-system";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as MediaLibrary from "expo-media-library";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as ScreenOrientation from "expo-screen-orientation";
import { useVideoPlayer, VideoView } from "expo-video";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputProps,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AutoScrollView } from "@/components/AutoScrollView";
import { ViolationIcon } from "@/components/ViolationIcon";
import { displayLabel } from "@/lib/violationLabels";
import { Assignment, useAssignments } from "@/context/AssignmentContext";
import { useAuth } from "@/context/AuthContext";
import { Spinner } from "@/components/ui/Spinner";
import { useColors } from "@/hooks/useColors";
import * as api from "@/lib/api";

const STATUS_DISPLAY: Record<Assignment["status"], string> = {
  active: "Pending",
  dispatched: "Assigned",
  resolved: "Resolved",
  acknowledged: "Dismissed",
};

const DISMISS_REASONS = [
  "False Alarm",
  "Already Resolved",
  "Duplicate Report",
  "Outside Jurisdiction",
  "Insufficient Evidence",
  "Camera Misdetection",
];

function formatDate(iso: string) {
  return new Date(iso).toLocaleString("en-PH", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function timeSince(iso: string) {
  const diff = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

interface DismissModalProps {
  visible: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}

function DismissModal({ visible, onClose, onConfirm }: DismissModalProps) {
  const c = useColors();
  const [selectedReason, setSelectedReason] = useState<string | null>(null);
  const [customNote, setCustomNote] = useState("");

  const canSubmit = !!selectedReason || customNote.trim().length > 0;

  const handleConfirm = () => {
    const parts: string[] = [];
    if (selectedReason) parts.push(selectedReason);
    if (customNote.trim()) parts.push(customNote.trim());
    onConfirm(parts.join(" — "));
    setSelectedReason(null);
    setCustomNote("");
  };

  const handleClose = () => {
    setSelectedReason(null);
    setCustomNote("");
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <KeyboardAvoidingView style={styles.modalBackdrop} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <Pressable style={styles.modalOverlay} onPress={handleClose} />
        <View style={[styles.modalSheet, { backgroundColor: c.card, borderColor: c.border }]}>
          <View style={[styles.modalHandle, { backgroundColor: c.border }]} />

          <View style={styles.modalHeader}>
            <View style={[styles.modalIconWrap, { backgroundColor: c.dangerLight }]}>
              <Feather name="x-circle" size={22} color={c.destructive} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.modalTitle, { color: c.foreground }]}>Dismiss Assignment</Text>
              <Text style={[styles.modalSubtitle, { color: c.mutedForeground }]}>Select a reason and/or add a description</Text>
            </View>
          </View>

          <Text style={[styles.modalSectionLabel, { color: c.foreground }]}>Reason</Text>
          <View style={styles.reasonGrid}>
            {DISMISS_REASONS.map((reason) => {
              const selected = selectedReason === reason;
              return (
                <Pressable
                  key={reason}
                  onPress={() => {
                    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                    setSelectedReason(selected ? null : reason);
                  }}
                  style={({ pressed }) => [
                    styles.reasonChip,
                    {
                      backgroundColor: selected ? c.dangerLight : c.muted,
                      borderColor: selected ? c.destructive : c.border,
                      opacity: pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  {selected && <Feather name="check" size={12} color={c.destructive} />}
                  <Text style={[styles.reasonText, { color: selected ? c.destructive : c.mutedForeground }]}>{reason}</Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.modalSectionLabel, { color: c.foreground, marginTop: 16 }]}>Why? (optional)</Text>
          <TextInput
            style={[styles.modalInput, { color: c.foreground, borderColor: c.border, backgroundColor: c.muted }]}
            placeholder="Describe why this is being dismissed..."
            placeholderTextColor={c.mutedForeground}
            value={customNote}
            onChangeText={setCustomNote}
            multiline
            numberOfLines={3}
            textAlignVertical="top"
          />

          <View style={styles.modalActions}>
            <Pressable onPress={handleClose} style={({ pressed }) => [styles.modalCancelBtn, { borderColor: c.border, opacity: pressed ? 0.7 : 1 }]}>
              <Text style={[styles.modalCancelText, { color: c.mutedForeground }]}>Cancel</Text>
            </Pressable>
            <Pressable
              onPress={handleConfirm}
              disabled={!canSubmit}
              style={({ pressed }) => [
                styles.modalConfirmBtn,
                { backgroundColor: canSubmit ? c.destructive : c.muted, borderColor: canSubmit ? c.destructive : c.border, opacity: pressed ? 0.8 : 1 },
              ]}
            >
              <Feather name="x" size={16} color={canSubmit ? "#fff" : c.mutedForeground} />
              <Text style={[styles.modalConfirmText, { color: canSubmit ? "#fff" : c.mutedForeground }]}>Dismiss Assignment</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// Scope is exactly these five codes — enforced here on the client, not
// assumed from the API response. A stale row (e.g. a leftover curfew
// ViolationType in some environment's DB) must not render as selectable.
//
// "disposal" was missing while the detector that raises it was being built, so
// an officer dispatched to a disposal alert reached a slip with nothing on it
// they could tick — the alert was citable in principle and uncitable in fact.
const IN_SCOPE_VIOLATION_CODES = ["smoking", "drinking", "parking", "theft", "disposal"];

// Every barangay of Zamboanga City, District I (West Coast) and District II
// (East Coast). MUST stay identical to core/constants.py's ZAMBOANGA_BARANGAYS:
// the API validates `violator_barangay` against it as model choices, so an
// option offered here but missing there is a form the officer can fill in and
// cannot submit. The two projects share no code, so tests_barangays.py compares
// this list against the backend's instead.
//
// A picker, not free text -- a typo'd barangay is the same class of problem as
// a duplicate violator record (name-matching downstream breaks on it). The
// sheet filters as you type, which is what makes a list this long usable.
const BARANGAY_OPTIONS = [
  { value: "ARENA_BLANCO", label: "Arena Blanco" },
  { value: "AYALA", label: "Ayala" },
  { value: "BALIWASAN", label: "Baliwasan" },
  { value: "BALUNO", label: "Baluno" },
  { value: "BOALAN", label: "Boalan" },
  { value: "BOLONG", label: "Bolong" },
  { value: "BUENAVISTA", label: "Buenavista" },
  { value: "BUNGUIAO", label: "Bunguiao" },
  { value: "BUSAY", label: "Busay" },
  { value: "CABALUAY", label: "Cabaluay" },
  { value: "CABATANGAN", label: "Cabatangan" },
  { value: "CACAO", label: "Cacao" },
  { value: "CALABASA", label: "Calabasa" },
  { value: "CALARIAN", label: "Calarian" },
  { value: "CAMINO_NUEVO", label: "Camino Nuevo" },
  { value: "CAMPO_ISLAM", label: "Campo Islam" },
  { value: "CANELAR", label: "Canelar" },
  { value: "CAPISAN", label: "Capisan" },
  { value: "CAWIT", label: "Cawit" },
  { value: "CULIANAN", label: "Culianan" },
  { value: "CURUAN", label: "Curuan" },
  { value: "DITA", label: "Dita" },
  { value: "DIVISORIA", label: "Divisoria" },
  { value: "DULIAN_PASONANCA", label: "Dulian – Pasonanca" },
  { value: "DULIAN_UPPER_BUNGUIAO", label: "Dulian (Upper Bunguiao)" },
  { value: "GUISAO", label: "Guisao" },
  { value: "GUIWAN", label: "Guiwan" },
  { value: "KASANYANGAN", label: "Kasanyangan" },
  { value: "LABUAN", label: "Labuan" },
  { value: "LAMISAHAN", label: "Lamisahan" },
  { value: "LANDANG_GUA", label: "Landang Gua" },
  { value: "LANDANG_LAUM", label: "Landang Laum" },
  { value: "LANZONES", label: "Lanzones" },
  { value: "LAPAKAN", label: "Lapakan" },
  { value: "LATUAN", label: "Latuan" },
  { value: "LA_PAZ", label: "La Paz" },
  { value: "LICOMO", label: "Licomo" },
  { value: "LIMAONG", label: "Limaong" },
  { value: "LIMPAPA", label: "Limpapa" },
  { value: "LUBIGAN", label: "Lubigan" },
  { value: "LUMAYANG", label: "Lumayang" },
  { value: "LUMBANGAN", label: "Lumbangan" },
  { value: "LUNZURAN", label: "Lunzuran" },
  { value: "MAASIN", label: "Maasin" },
  { value: "MALAGUTAY", label: "Malagutay" },
  { value: "MAMPANG", label: "Mampang" },
  { value: "MANAHPA", label: "Manahpa" },
  { value: "MANGUSU", label: "Mangusu" },
  { value: "MANICAHAN", label: "Manicahan" },
  { value: "MARIKI", label: "Mariki" },
  { value: "MERCEDES", label: "Mercedes" },
  { value: "MUTI", label: "Muti" },
  { value: "PAMUCUTAN", label: "Pamucutan" },
  { value: "PANGAPUYAN", label: "Pangapuyan" },
  { value: "PANUBIGAN", label: "Panubigan" },
  { value: "PASHIMANTA", label: "Pashimanta" },
  { value: "PASOBOLONG", label: "Pasobolong" },
  { value: "PASONANCA", label: "Pasonanca" },
  { value: "PATALON", label: "Patalon" },
  { value: "PUTIK", label: "Putik" },
  { value: "QUINIPUT", label: "Quiniput" },
  { value: "RECODO", label: "Recodo" },
  { value: "RIO_HONDO", label: "Rio Hondo" },
  { value: "SALAAN", label: "Salaan" },
  { value: "SANGAH", label: "Sangah" },
  { value: "SAN_JOSE_CAWA_CAWA", label: "San Jose – Cawa-Cawa" },
  { value: "SAN_JOSE_GUSU", label: "San Jose – Gusu" },
  { value: "SAN_ROQUE", label: "San Roque" },
  { value: "SIBULAO", label: "Sibulao" },
  { value: "SINUBUNG", label: "Sinubung" },
  { value: "SINUNUC", label: "Sinunuc" },
  { value: "STA_BARBARA", label: "Sta. Barbara" },
  { value: "STA_CATALINA", label: "Sta. Catalina" },
  { value: "STA_MARIA", label: "Sta. Maria" },
  { value: "STO_NINO", label: "Sto. Niño" },
  { value: "TAGASILAY", label: "Tagasilay" },
  { value: "TAGUITI", label: "Taguiti" },
  { value: "TALABAAN", label: "Talabaan" },
  { value: "TALISAYAN", label: "Talisayan" },
  { value: "TALON_TALON", label: "Talon-talon" },
  { value: "TALUKSANGAY", label: "Taluksangay" },
  { value: "TETUAN", label: "Tetuan" },
  { value: "TICTAPUL", label: "Tictapul" },
  { value: "TIGBALABAG", label: "Tigbalabag" },
  { value: "TIGTABON", label: "Tigtabon" },
  { value: "TOLOSA", label: "Tolosa" },
  { value: "TUGBUNGAN", label: "Tugbungan" },
  { value: "TULUNGATUNG", label: "Tulungatung" },
  { value: "TUMAGA", label: "Tumaga" },
  { value: "TUMALUTAB", label: "Tumalutab" },
  { value: "TUMITUS", label: "Tumitus" },
  { value: "VICTORIA", label: "Victoria" },
  { value: "VITALI", label: "Vitali" },
  { value: "ZAMBOWOOD", label: "Zambowood" },
  { value: "ZONE_I", label: "Zone I" },
  { value: "ZONE_II", label: "Zone II" },
  { value: "ZONE_III", label: "Zone III" },
  { value: "ZONE_IV", label: "Zone IV" },
  { value: "UNKNOWN", label: "Unknown / outside Zamboanga City" },
];

// A picker, not free text — a typo'd suffix is the same class of problem as a
// duplicate violator record (name-matching downstream breaks on it). "None"
// maps to "" so the submitted value is unchanged from what an empty free-text
// field already produced.
const SUFFIX_OPTIONS = ["None", "Jr.", "Sr.", "II", "III", "IV"];

function normalizeName(...parts: string[]): string {
  return parts.join(" ").trim().toLowerCase().replace(/\s+/g, " ");
}

interface UnderlineInputProps extends Omit<TextInputProps, "placeholder" | "placeholderTextColor"> {
  // Omitted (e.g. for Notes, which sits under its own section header
  // already) rather than "" — an empty string would still reserve the
  // label's line height and leave a blank gap above the field.
  label?: string;
  required?: boolean;
  // A sample answer, shown faded as "Ex. <example>" while the field is empty, so
  // it reads as a hint and not as something already typed.
  example?: string;
}

// Shared by every free-text field in ResolveModal (name parts, notes) so the
// form reads as one style: transparent background, a 1px bottom rule, and —
// the only strong visual weight in the section — a thicker accent-coloured
// rule while focused. `style` (e.g. Notes' taller minHeight) is layered on
// top of, not instead of, that base look.
const UnderlineInput = React.forwardRef<TextInput, UnderlineInputProps>(function UnderlineInput(
  { label, required, example, value, onChangeText, onFocus, onBlur, style, ...rest },
  ref
) {
  const c = useColors();
  const [focused, setFocused] = useState(false);

  return (
    <View style={cfStyles.fieldGroup}>
      {label && <Text style={[cfStyles.fieldLabel, { color: c.mutedForeground }]}>{label}{required ? " *" : ""}</Text>}
      <TextInput
        ref={ref}
        style={[
          cfStyles.underlineInput,
          { color: c.foreground, backgroundColor: c.background, borderColor: focused ? c.foreground : c.border },
          style,
        ]}
        placeholder={example ? `Ex. ${example}` : required ? "Required" : "Optional"}
        // Half-strength: clearly a hint, never mistaken for typed text. (Colours here are 6-digit hex.)
        placeholderTextColor={`${c.mutedForeground}80`}
        value={value}
        onChangeText={onChangeText}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        {...rest}
      />
    </View>
  );
});

interface ResolveModalProps {
  visible: boolean;
  assignment: Assignment;
  officerId: number | null;
  officerName: string;
  existingCitations: api.ApiCitation[];
  // Non-null puts the sheet in EDIT mode: the form opens filled in with this
  // citation and saving PATCHes it. Null is the normal "file a new one" mode.
  // One sheet rather than two because the fields, the pickers and the
  // validation are the same — a second form would be the same code drifting
  // apart.
  editing: api.ApiCitation | null;
  // Chosen from the preview behind the "N filed so far" banner: reopen the
  // record file this officer filed last so a mistake in it can be corrected,
  // instead of leaving the only way back a close-and-reopen of the whole sheet.
  onEditPrevious: (citation: api.ApiCitation) => void;
  onClose: () => void;
  onFiled: () => void;
  onFinished: () => void;
}

function ResolveModal({
  visible,
  assignment,
  officerId,
  officerName,
  existingCitations,
  editing,
  onEditPrevious,
  onClose,
  onFiled,
  onFinished,
}: ResolveModalProps) {
  const c = useColors();
  // A definite height (not maxHeight) is required for the ScrollView below
  // to resolve flex: 1 — see the sheet's style comment for why.
  const { height: windowHeight } = useWindowDimensions();

  const [violationTypes, setViolationTypes] = useState<api.ApiViolationType[]>([]);
  const [typesLoading, setTypesLoading] = useState(true);
  const [selectedTypeIds, setSelectedTypeIds] = useState<Set<number>>(new Set());
  const [typesExpanded, setTypesExpanded] = useState(false);

  const [firstName, setFirstName] = useState("");
  const [middleName, setMiddleName] = useState("");
  const [lastName, setLastName] = useState("");
  const [suffix, setSuffix] = useState("");
  const [violatorBarangay, setViolatorBarangay] = useState<string | null>(null);
  const [violatorPhone, setViolatorPhone] = useState("");
  // Typed from the paper ticket, never generated. Optional until a ticket exists.
  const [ticketNo, setTicketNo] = useState("");
  const [ticketError, setTicketError] = useState("");
  const pickTicketPhoto = async (camera: boolean) => {
    try {
      const perm = camera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) { setTicketError(camera ? "Camera permission is needed to take a photo." : "Photo access is needed to choose a picture."); return; }
      const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.7 };
      const res = camera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
      if (!res.canceled && res.assets[0]) {
        setTicketPhoto({ uri: res.assets[0].uri, mimeType: res.assets[0].mimeType });
        setTicketError("");
      }
    } catch {
      setTicketError("Couldn't open the camera. Try again.");
    }
  };
  const [ticketPhoto, setTicketPhoto] = useState<{ uri: string; mimeType?: string | null } | null>(null);
  const [carriedBarangay, setCarriedBarangay] = useState(false);
  const [notes, setNotes] = useState("");

  const [barangaySheetVisible, setBarangaySheetVisible] = useState(false);
  // What the officer has typed into the barangay sheet's filter. There are
  // ninety-nine of them; scrolling that on a phone to reach "Talon-talon" is
  // not a thing anyone should be asked to do mid-report.
  const [barangayQuery, setBarangayQuery] = useState("");
  const [suffixSheetVisible, setSuffixSheetVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reviewState, setReviewState] = useState<{ action: "finish" | "another"; duplicateName: string | null } | null>(null);
  const [previousFileVisible, setPreviousFileVisible] = useState(false);
  const [finishConfirmVisible, setFinishConfirmVisible] = useState(false);
  const [formError, setFormError] = useState("");

  // Fill the form from the citation being corrected, and empty it again on the
  // way back to filing mode — otherwise the next "add another" would open
  // holding the last edited person's details.
  useEffect(() => {
    if (!visible) return;
    if (editing) {
      setFirstName(editing.first_name_entered);
      setMiddleName(editing.middle_name_entered);
      setLastName(editing.last_name_entered);
      setSuffix(editing.suffix_entered);
      setViolatorBarangay(editing.violator_barangay);
      setViolatorPhone(editing.violator_phone ?? "");
      setTicketNo(editing.ticket_id ?? "");
      setTicketError("");
      setTicketPhoto(null);
      setSelectedTypeIds(new Set(editing.violations));
      setNotes(editing.notes);
      setCarriedBarangay(false);
      setTypesExpanded(false);
    } else {
      setFirstName("");
      setMiddleName("");
      setLastName("");
      setSuffix("");
      setViolatorBarangay(null);
      setViolatorPhone("");
      setTicketNo("");
      setTicketError("");
      setTicketPhoto(null);
      setSelectedTypeIds(new Set());
      setNotes("");
      setCarriedBarangay(false);
    }
    setFormError("");
    setJustFiledName(null);
    setPreviousFileVisible(false);
    setFinishConfirmVisible(false);
  }, [editing, visible]);

  const lastNameRef = useRef<TextInput>(null);
  const scrollRef = useRef<ScrollView>(null);
  // Synchronous guard against a double-tap firing doSubmit twice before
  // React re-renders `submitting` — state updates aren't fast enough to
  // rely on alone for this.
  const submitLockRef = useRef(false);

  // Brief, unmistakable acknowledgment that the previous citation actually
  // filed and this is a fresh one — the persistent "N filed" banner count
  // ticking up is too quiet on its own to read as a state change.
  const [justFiledName, setJustFiledName] = useState<string | null>(null);
  const justFiledAnim = useRef(new Animated.Value(0)).current;

  // Re-triggering interrupts the running sequence (Animated stops the prior
  // one automatically); its callback then fires with finished:false, so it
  // correctly skips clearing the name the new sequence just set.
  const announceJustFiled = (name: string) => {
    setJustFiledName(name);
    justFiledAnim.setValue(0);
    Animated.sequence([
      Animated.timing(justFiledAnim, { toValue: 1, duration: 150, useNativeDriver: true }),
      Animated.delay(1400),
      Animated.timing(justFiledAnim, { toValue: 0, duration: 300, useNativeDriver: true }),
    ]).start(({ finished }) => {
      if (finished) setJustFiledName(null);
    });
  };

  // Fresh form + freshly-fetched, scope-filtered violation types every time
  // the modal opens (not on every render — a mid-session "add another" reset
  // is handled separately, inside doSubmit, so it doesn't refetch).
  useEffect(() => {
    if (!visible) return;
    setTypesLoading(true);
    api
      .getViolationTypes()
      .then((res) => {
        const all = Array.isArray(res) ? res : res.results;
        const inScope = all.filter((t) => IN_SCOPE_VIOLATION_CODES.includes(t.code));
        setViolationTypes(inScope);
        const detected = inScope.find((t) => t.code === assignment.violationType.code);
        setSelectedTypeIds(detected ? new Set([detected.id]) : new Set());
        // Nothing to confirm-and-collapse if the alert's type isn't one we
        // could pre-check — go straight to the full picker.
        setTypesExpanded(!detected);
      })
      .catch(() => setViolationTypes([]))
      .finally(() => setTypesLoading(false));

    setFirstName("");
    setMiddleName("");
    setLastName("");
    setSuffix("");
    setViolatorBarangay(null);
    setViolatorPhone("");
    setTicketNo("");
    setTicketError("");
    setTicketPhoto(null);
    setCarriedBarangay(false);
    setNotes("");
    setFormError("");
    setJustFiledName(null);
  }, [visible, assignment.violationType.code]);

  const toggleType = (id: number) =>
    setSelectedTypeIds((prev) => {
      const n = new Set(prev);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const canSubmit =
    firstName.trim().length > 0 &&
    lastName.trim().length > 0 &&
    !!violatorBarangay &&
    selectedTypeIds.size > 0 &&
    !submitting;

  const findDuplicate = () => {
    const entered = normalizeName(firstName, lastName);
    return existingCitations.find(
      // The citation being corrected always matches its own name, which would
      // warn "already cited" about the person you are editing.
      (ec) => ec.id !== editing?.id
        && normalizeName(ec.first_name_entered, ec.last_name_entered) === entered,
    );
  };

  const doSubmit = async (action: "finish" | "another") => {
    if (!canSubmit || officerId == null) return;
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setSubmitting(true);
    setFormError("");
    setTicketError("");
    try {
      if (editing) {
        // A correction, not a second filing: the alert is never resolved from
        // here (the server refuses to touch it either way) and the sheet just
        // closes. `violator` is left out — the server re-resolves it from the
        // names, which is the whole reason a rename has to go through PATCH
        // rather than being written client-side.
        await api.updateCitation(editing.id, {
          first_name_entered: firstName.trim(),
          middle_name_entered: middleName.trim(),
          last_name_entered: lastName.trim(),
          suffix_entered: suffix,
          violator_barangay: violatorBarangay!,
          violator_phone: violatorPhone.trim(),
          ticket_id: ticketNo.trim() || null,
          violations: [...selectedTypeIds],
          notes: notes.trim(),
        });
        if (ticketPhoto) await uploadPhotoQuietly(editing.id);
        onFiled();
        if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        onClose();
        return;
      }
      const created = await api.createCitation({
        alert: assignment.dbId,
        officer: officerId,
        first_name_entered: firstName.trim(),
        middle_name_entered: middleName.trim(),
        last_name_entered: lastName.trim(),
        suffix_entered: suffix,
        barangay_of_violation: "TETUAN",
        violator_barangay: violatorBarangay!,
        violator_phone: violatorPhone.trim(),
        ticket_id: ticketNo.trim() || null,
        violations: [...selectedTypeIds],
        notes: notes.trim(),
        resolve_alert: false,
      });
      if (ticketPhoto) await uploadPhotoQuietly(created.id);
      onFiled();

      if (action === "finish") {
        onFinished();
      } else {
        const filedName = [firstName.trim(), lastName.trim()].filter(Boolean).join(" ");
        // Carry forward violation types + barangay; name and notes are
        // per-person and always cleared. Cursor goes straight to last name.
        setFirstName("");
        setMiddleName("");
        setLastName("");
        setSuffix("");
        setCarriedBarangay(true);
        setNotes("");
        setTicketNo("");
        setTicketPhoto(null);
        // Carried types are already "confirmed" — re-collapse rather than
        // leave the full picker open for the next person.
        setTypesExpanded(false);
        scrollRef.current?.scrollTo({ y: 0, animated: true });
        if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        announceJustFiled(filedName);
        requestAnimationFrame(() => lastNameRef.current?.focus());
      }
    } catch (err) {
      // A ticket number already used is shown under its own field, not as a general failure.
      const ticketMsg = err instanceof api.ApiError
        ? (err.data as { ticket_id?: string[] } | null)?.ticket_id?.[0]
        : undefined;
      if (ticketMsg) {
        setTicketError(ticketMsg);
      } else {
        setFormError(err instanceof Error ? err.message
          : editing ? "Failed to save the correction." : "Failed to save record file.");
      }
    } finally {
      setSubmitting(false);
      submitLockRef.current = false;
    }
  };

  // The record is already saved by the time the photo goes up, so a failed
  // upload must not read as a failed filing: say so and carry on.
  const uploadPhotoQuietly = async (citationId: number) => {
    try {
      if (ticketPhoto) await api.uploadTicketPhoto(citationId, ticketPhoto.uri, ticketPhoto.mimeType);
    } catch {
      setFormError("The record was saved, but the ticket photo could not be uploaded.");
    }
  };

  const handlePress = (action: "finish" | "another") => {
    if (!canSubmit) return;
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const dup = findDuplicate();
    setReviewState({ action, duplicateName: dup?.violator_name ?? null });
  };

  const confirmReview = () => {
    if (!reviewState) return;
    const { action } = reviewState;
    setReviewState(null);
    doSubmit(action);
  };

  const hasFiledAny = existingCitations.length > 0;
  // "Save & add another" clears the name fields, so `canSubmit` goes false and
  // the officer who turns out to have no second violator was left with two
  // dead buttons and no way to resolve the scene short of inventing one. Once
  // something IS filed, an untouched form means "I'm done": finish files
  // nothing and just resolves. Untouched is judged on the per-person fields
  // only — barangay and violation types are deliberately carried forward, so
  // they are set on a form nobody has typed into.
  const formUntouched = !firstName.trim() && !middleName.trim() && !lastName.trim()
    && !suffix && !notes.trim();
  const canFinishWithoutFiling = !editing && hasFiledAny && formUntouched && !submitting;

  const finishWithoutFiling = () => {
    setFinishConfirmVisible(false);
    if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    onFinished();
  };
  // What the back arrow goes to: the most recent record file on this scene
  // that THIS officer filed (the server list is newest-first), which is the
  // only one it would let them correct — CanEditOwnOpenCitation. Nothing to
  // go back to while already correcting one, so the arrow is absent in edit
  // mode and the banner stays a plain banner.
  const previousCitation = editing || officerId == null
    ? null
    : existingCitations.find((ec) => ec.officer === officerId) ?? null;
  const FiledBanner = previousCitation ? Pressable : View;
  // Warned about in the preview, because filling the form from the previous
  // record file overwrites whatever has been typed for the next person.
  const hasTypedForNext = !!(firstName.trim() || lastName.trim() || middleName.trim() || notes.trim());

  const editPreviousFile = () => {
    const target = previousCitation;
    setPreviousFileVisible(false);
    if (!target) return;
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    onEditPrevious(target);
  };

  const selectedBarangayLabel = BARANGAY_OPTIONS.find((b) => b.value === violatorBarangay)?.label;
  // Matched on the LABEL, which is what is on screen and what the officer is
  // typing from. Case- and punctuation-insensitive, so "sto nino" finds
  // "Sto. Niño" and "talon talon" finds "Talon-talon" — an officer should not
  // have to reproduce a full stop or an n-tilde to find a barangay.
  const barangayNeedle = barangayQuery.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
  const barangayMatches = barangayNeedle
    ? BARANGAY_OPTIONS.filter((b) =>
        b.label.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
          .toLowerCase().replace(/[^a-z0-9]+/g, "").includes(barangayNeedle))
    : BARANGAY_OPTIONS;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView style={rStyles.backdrop} behavior={Platform.OS === "ios" ? "padding" : "height"}>
        <Pressable style={rStyles.overlay} onPress={onClose} />
        <View style={[rStyles.sheet, { backgroundColor: c.background, borderColor: c.border, height: windowHeight * 0.92 }]}>
          <View style={[rStyles.handle, { backgroundColor: c.border }]} />

          <View style={rStyles.header}>
            <View style={[rStyles.iconWrap, { backgroundColor: c.secondary }]}>
              <Feather name="file-text" size={20} color={c.primary} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[rStyles.title, { color: c.foreground }]}>
                {editing ? "Edit Record File" : "File Resolution"}
              </Text>
              <Text style={[rStyles.subtitle, { color: c.mutedForeground }]}>
                {editing
                  ? `Correcting ${editing.violator_name}`
                  : `${officerName || "Officer"} · Tetuan (violation site) · ${formatDate(assignment.dispatchedAt)}`}
              </Text>
            </View>
            <Pressable
              onPress={onClose}
              style={[rStyles.closeBtn, { backgroundColor: c.secondary }]}
              accessibilityLabel="Close"
              accessibilityRole="button"
            >
              <Feather name="x" size={16} color={c.mutedForeground} />
            </Pressable>
          </View>

          <ScrollView
            ref={scrollRef}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            style={{ flex: 1 }}
            contentContainerStyle={{ paddingTop: 6, paddingBottom: 20 }}
          >
            {justFiledName && !editing && (
              <Animated.View
                style={[
                  cfStyles.justFiledBanner,
                  { backgroundColor: c.success, opacity: justFiledAnim, transform: [{ scale: justFiledAnim.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] },
                ]}
              >
                <Feather name="check-circle" size={15} color="#fff" />
                <Text style={cfStyles.justFiledBannerText}>
                  Record file saved for {justFiledName} — ready for the next person
                </Text>
              </Animated.View>
            )}

            {hasFiledAny && !editing && (
              <FiledBanner
                {...(previousCitation
                  ? {
                      onPress: () => {
                        if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        setPreviousFileVisible(true);
                      },
                      accessibilityRole: "button" as const,
                      accessibilityLabel: `View the last record file filed, for ${previousCitation.violator_name}`,
                    }
                  : {})}
                style={[cfStyles.filedBanner, { backgroundColor: c.successLight, borderColor: c.success }]}
              >
                <Feather name="check-circle" size={14} color={c.success} />
                {/* The count is the banner's job; the hint is there because
                    nothing else on this sheet says a green strip can be
                    tapped, and an officer who does not know that has no way
                    back from an accidental "Save & add another". */}
                <Text style={[cfStyles.filedBannerText, { color: c.success }]}>
                  {existingCitations.length} record file{existingCitations.length !== 1 ? "s" : ""} filed so far for this scene
                  {previousCitation ? " — tap to view the last one" : ""}
                </Text>
                {!!previousCitation && <Feather name="chevron-right" size={14} color={c.success} />}
              </FiledBanner>
            )}

            <Text style={[cfStyles.sectionLabel, { color: c.foreground }]}>Violation types</Text>
            {typesLoading ? (
              <View style={{ marginVertical: 12, alignItems: "center" }}>
                <Spinner label="Loading violation types" />
              </View>
            ) : (
              <Pressable
                onPress={() => setTypesExpanded((v) => !v)}
                accessibilityRole="button"
                accessibilityLabel="Choose violation types"
                accessibilityState={{ expanded: typesExpanded }}
                style={[cfStyles.underlineInput, cfStyles.underlinePicker, { borderColor: c.border, backgroundColor: c.card, minHeight: 52 }]}
              >
                <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {violationTypes.filter((t) => selectedTypeIds.has(t.id)).length === 0 ? (
                    <Text style={{ color: c.mutedForeground, fontSize: 14 }}>Select violation types</Text>
                  ) : (
                    violationTypes.filter((t) => selectedTypeIds.has(t.id)).map((t) => (
                      <View key={t.id} style={{ flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: `${t.color}22` }}>
                        <ViolationIcon code={t.code} icon={t.icon} size={12} color={t.color} />
                        <Text style={{ color: t.color, fontSize: 12, fontFamily: "Inter_700Bold" }}>{displayLabel(t)}</Text>
                      </View>
                    ))
                  )}
                </View>
                <Feather name={typesExpanded ? "chevron-up" : "chevron-down"} size={16} color={c.mutedForeground} />
              </Pressable>
            )}
            {!typesLoading && typesExpanded && (
              <View style={cfStyles.typeGrid}>
                {violationTypes.map((t) => {
                  const checked = selectedTypeIds.has(t.id);
                  return (
                    <Pressable
                      key={t.id}
                      onPress={() => toggleType(t.id)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked }}
                      accessibilityLabel={displayLabel(t)}
                      style={({ pressed }) => [
                        cfStyles.typeRow,
                        {
                          backgroundColor: checked ? `${t.color}18` : c.secondary,
                          borderColor: checked ? t.color : c.border,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <ViolationIcon code={t.code} icon={t.icon} size={18} color={checked ? t.color : c.mutedForeground} />
                      <Text style={[cfStyles.typeLabel, { color: checked ? t.color : c.foreground }]}>{displayLabel(t)}</Text>
                      {checked && <Feather name="check" size={16} color={t.color} style={{ marginLeft: "auto" }} />}
                    </Pressable>
                  );
                })}
              </View>
            )}

            <View style={[cfStyles.formCard, { backgroundColor: c.card, borderColor: c.border }]}>
            <Text style={[cfStyles.sectionLabel, { color: c.foreground }]}>Ticket</Text>
            <UnderlineInput
              label="Ticket no. (optional)"
              example="2026-001234"
              value={ticketNo}
              onChangeText={(t) => { setTicketNo(t); if (ticketError) setTicketError(""); }}
              autoCapitalize="characters"
              autoCorrect={false}
              autoComplete="off"
              maxLength={60}
              style={{ fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) }}
            />
            {!!ticketError && <Text style={[cfStyles.errorText, { color: c.destructive }]}>{ticketError}</Text>}
            <View style={{ marginTop: 12 }}>
              {ticketPhoto ? (
                <View>
                  <Image source={{ uri: ticketPhoto.uri }} style={{ width: "100%", height: 180, borderRadius: 14 }} contentFit="cover" />
                  <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
                    <Pressable onPress={() => pickTicketPhoto(true)} style={[cfStyles.photoBtn, { borderColor: c.border }]}>
                      <Feather name="camera" size={14} color={c.foreground} />
                      <Text style={{ color: c.foreground, fontSize: 13, fontFamily: "Inter_600SemiBold" }}>Retake</Text>
                    </Pressable>
                    <Pressable onPress={() => setTicketPhoto(null)} style={[cfStyles.photoBtn, { borderColor: c.border }]}>
                      <Feather name="trash-2" size={14} color={c.destructive} />
                      <Text style={{ color: c.destructive, fontSize: 13, fontFamily: "Inter_600SemiBold" }}>Remove</Text>
                    </Pressable>
                  </View>
                </View>
              ) : (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <Pressable onPress={() => pickTicketPhoto(true)} style={[cfStyles.photoBtn, { borderColor: c.border, borderStyle: "dashed" }]}>
                    <Feather name="camera" size={15} color={c.foreground} />
                    <Text style={{ color: c.foreground, fontSize: 13, fontFamily: "Inter_600SemiBold" }}>Take photo</Text>
                  </Pressable>
                  <Pressable onPress={() => pickTicketPhoto(false)} style={[cfStyles.photoBtn, { borderColor: c.border, borderStyle: "dashed" }]}>
                    <Feather name="image" size={15} color={c.foreground} />
                    <Text style={{ color: c.foreground, fontSize: 13, fontFamily: "Inter_600SemiBold" }}>Choose</Text>
                  </Pressable>
                </View>
              )}
            </View>
            {!ticketNo.trim() && (
              <Text style={{ color: c.mutedForeground, fontSize: 12, marginTop: 4 }}>No ticket yet — type the number printed on the paper ticket once it is issued.</Text>
            )}
            </View>

            <View style={[cfStyles.formCard, { backgroundColor: c.card, borderColor: c.border }]}>
            <Text style={[cfStyles.sectionLabel, { color: c.foreground }]}>Violator name</Text>
            <UnderlineInput label="First name" required example="Mathew" value={firstName} onChangeText={setFirstName} />
            <UnderlineInput label="Middle name" example="Santos" value={middleName} onChangeText={setMiddleName} />
            <UnderlineInput label="Last name" required example="Reyes" ref={lastNameRef} value={lastName} onChangeText={setLastName} />
            <View style={cfStyles.fieldGroup}>
              <Text style={[cfStyles.fieldLabel, { color: c.mutedForeground }]}>Suffix</Text>
              <Pressable
                onPress={() => setSuffixSheetVisible(true)}
                style={[cfStyles.underlineInput, cfStyles.underlinePicker, { borderColor: c.border, backgroundColor: c.background }]}
                accessibilityRole="button"
                accessibilityLabel="Select suffix"
              >
                <Text style={[cfStyles.underlinePickerText, { color: suffix ? c.foreground : c.mutedForeground }]}>
                  {suffix || "None"}
                </Text>
                <Feather name="chevron-down" size={16} color={c.mutedForeground} />
              </Pressable>
            </View>
            </View>

            <View style={[cfStyles.formCard, { backgroundColor: c.card, borderColor: c.border }]}>
            <Text style={[cfStyles.sectionLabel, { color: c.foreground }]}>Violator&apos;s phone number</Text>
            <UnderlineInput
              label="Phone number (optional)"
              example="0917 123 4567"
              value={violatorPhone}
              onChangeText={setViolatorPhone}
              keyboardType="phone-pad"
              maxLength={20}
              autoComplete="off"
            />

            <Text style={[cfStyles.sectionLabel, { color: c.foreground, marginTop: 18 }]}>Violator&apos;s home barangay</Text>
            <Pressable
              onPress={() => setBarangaySheetVisible(true)}
              style={[cfStyles.underlineInput, cfStyles.underlinePicker, { borderColor: c.border, backgroundColor: c.background }]}
              accessibilityRole="button"
              accessibilityLabel="Select violator's home barangay"
            >
              <Feather name="map-pin" size={15} color={c.mutedForeground} />
              <Text style={[cfStyles.underlinePickerText, { color: violatorBarangay ? c.foreground : c.mutedForeground }]}>
                {selectedBarangayLabel ?? "Select barangay…"}
              </Text>
              {carriedBarangay && violatorBarangay && (
                <View style={[cfStyles.sameAsBadge, { backgroundColor: c.infoLight }]}>
                  <Text style={[cfStyles.sameAsBadgeText, { color: c.info }]}>same as previous</Text>
                </View>
              )}
              <Feather name="chevron-right" size={16} color={c.mutedForeground} />
            </Pressable>
            </View>

            <View style={[cfStyles.formCard, { backgroundColor: c.card, borderColor: c.border }]}>
            <Text style={[cfStyles.sectionLabel, { color: c.foreground }]}>Notes (optional)</Text>
            <TextInput
              style={[cfStyles.notesInput, { color: c.foreground, borderColor: c.border, backgroundColor: c.muted }]}
              placeholder="e.g. two others fled on approach"
              placeholderTextColor={c.mutedForeground}
              value={notes}
              onChangeText={setNotes}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
            />
            </View>

            {!!formError && <Text style={[cfStyles.errorText, { color: c.destructive }]}>{formError}</Text>}

            {!editing && <Pressable
              onPress={() => handlePress("another")}
              disabled={!canSubmit}
              accessibilityRole="button"
              accessibilityLabel="Save this violator and add another"
              style={[
                cfStyles.addAnotherBtn,
                hasFiledAny
                  ? { backgroundColor: c.info, borderColor: c.info }
                  : { backgroundColor: "transparent", borderColor: c.border },
                { opacity: !canSubmit ? 0.5 : 1 },
              ]}
            >
              <Feather name="user-plus" size={15} color={hasFiledAny ? "#fff" : c.foreground} />
              <Text style={[cfStyles.secondaryBtnText, { color: hasFiledAny ? "#fff" : c.foreground }]}>+ Save & add another violator</Text>
            </Pressable>}
          </ScrollView>

          <View style={cfStyles.actionRow}>
            <Pressable
              onPress={() => (canSubmit ? handlePress("finish") : setFinishConfirmVisible(true))}
              disabled={!canSubmit && !canFinishWithoutFiling}
              accessibilityRole="button"
              accessibilityLabel={editing
                ? "Save the correction to this record file"
                : canSubmit
                  ? "Save and finish, resolving this assignment"
                  : "Finish without another violator, resolving this assignment"}
              style={[cfStyles.primaryBtn, {
                backgroundColor: c.success,
                opacity: !canSubmit && !canFinishWithoutFiling ? 0.5 : 1,
              }]}
            >
              {submitting ? (
                <Spinner size={18} color="#ffffff" track="rgba(255,255,255,0.3)" />
              ) : (
                <>
                  <Feather name={editing ? "save" : "check-circle"} size={16} color="#ffffff" />
                  <Text style={[cfStyles.primaryBtnText, { color: "#ffffff" }]}>
                    {editing
                      ? "Save changes"
                      : canSubmit
                        ? "Save & finish"
                        : `Finish · ${existingCitations.length} filed`}
                  </Text>
                </>
              )}
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>

      <Modal
        visible={barangaySheetVisible}
        animationType="slide"
        transparent
        onRequestClose={() => { setBarangaySheetVisible(false); setBarangayQuery(""); }}
      >
        <Pressable
          style={rStyles.overlay}
          onPress={() => { setBarangaySheetVisible(false); setBarangayQuery(""); }}
        />
        <View style={[cfStyles.barangaySheet, { backgroundColor: c.card, borderColor: c.border }]}>
          <View style={[rStyles.handle, { backgroundColor: c.border }]} />
          <Text style={[rStyles.title, { color: c.foreground, marginBottom: 10 }]}>Home barangay</Text>
          <View style={[cfStyles.barangaySearch, { backgroundColor: c.secondary, borderColor: c.border }]}>
            <Feather name="search" size={15} color={c.mutedForeground} />
            <TextInput
              value={barangayQuery}
              onChangeText={setBarangayQuery}
              placeholder="Search barangay"
              placeholderTextColor={c.mutedForeground}
              autoCorrect={false}
              autoCapitalize="none"
              style={[cfStyles.barangaySearchInput, { color: c.foreground }]}
            />
            {barangayQuery.length > 0 && (
              <Pressable onPress={() => setBarangayQuery("")} accessibilityRole="button"
                accessibilityLabel="Clear search" hitSlop={8}>
                <Feather name="x" size={15} color={c.mutedForeground} />
              </Pressable>
            )}
          </View>
          {/* Scrolls, because ninety-nine rows do not fit a sheet. */}
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={cfStyles.barangayList}
            contentContainerStyle={cfStyles.barangayListContent}
          >
            {barangayMatches.map((b) => (
              <Pressable
                key={b.value}
                onPress={() => {
                  setViolatorBarangay(b.value);
                  setCarriedBarangay(false);
                  setBarangaySheetVisible(false);
                  setBarangayQuery("");
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: violatorBarangay === b.value }}
                style={[
                  cfStyles.barangayRow,
                  { backgroundColor: violatorBarangay === b.value ? c.successLight : c.secondary, borderColor: c.border },
                ]}
              >
                <Text style={[cfStyles.barangayRowText, { color: c.foreground }]}>{b.label}</Text>
                {violatorBarangay === b.value && <Feather name="check" size={16} color={c.success} />}
              </Pressable>
            ))}
            {barangayMatches.length === 0 && (
              <Text style={[cfStyles.barangayEmpty, { color: c.mutedForeground }]}>
                No barangay matches “{barangayQuery.trim()}”. Pick “Unknown / outside
                Zamboanga City” if they live elsewhere.
              </Text>
            )}
          </ScrollView>
        </View>
      </Modal>

      <Modal visible={suffixSheetVisible} animationType="slide" transparent onRequestClose={() => setSuffixSheetVisible(false)}>
        <Pressable style={rStyles.overlay} onPress={() => setSuffixSheetVisible(false)} />
        <View style={[cfStyles.barangaySheet, { backgroundColor: c.card, borderColor: c.border }]}>
          <View style={[rStyles.handle, { backgroundColor: c.border }]} />
          <Text style={[rStyles.title, { color: c.foreground, marginBottom: 10 }]}>Suffix</Text>
          {SUFFIX_OPTIONS.map((opt) => {
            // "None" is the picker's face for the empty string the field
            // already defaults to and submits — not a fifth real value.
            const optValue = opt === "None" ? "" : opt;
            const selected = suffix === optValue;
            return (
              <Pressable
                key={opt}
                onPress={() => {
                  setSuffix(optValue);
                  setSuffixSheetVisible(false);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                style={[cfStyles.barangayRow, { backgroundColor: selected ? c.successLight : c.secondary, borderColor: c.border }]}
              >
                <Text style={[cfStyles.barangayRowText, { color: c.foreground }]}>{opt}</Text>
                {selected && <Feather name="check" size={16} color={c.success} />}
              </Pressable>
            );
          })}
        </View>
      </Modal>

      {/* Reached by tapping the "N filed so far" banner. It opens as a VIEW of
          the last record file this officer filed on this scene — who, what for,
          where they live, any notes — with correcting it as a second step.

          A preview rather than a bare yes/no, because the usual way here is an
          accidental "Save & add another": the question in the officer's head is
          "what did I just file?", and a dialog that only says a name cannot
          answer it. Going straight into the form would answer it by
          overwriting whatever has been typed for the next person. */}
      <Modal visible={previousFileVisible} animationType="fade" transparent onRequestClose={() => setPreviousFileVisible(false)}>
        <Pressable style={officersStyles.overlay} onPress={() => setPreviousFileVisible(false)}>
          <Pressable
            style={[officersStyles.sheet, { backgroundColor: c.card, borderColor: c.border }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={rStyles.header}>
              <View style={[rStyles.iconWrap, { backgroundColor: c.successLight }]}>
                <Feather name="file-text" size={18} color={c.success} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[rStyles.title, { color: c.foreground }]}>Previous record file</Text>
                <Text style={[rStyles.subtitle, { color: c.mutedForeground }]}>
                  {previousCitation ? `Filed ${formatDate(previousCitation.created_at)}` : ""}
                </Text>
              </View>
            </View>

            {/* Capped and scrollable: notes are free text, and a long one would
                otherwise push Edit off the bottom of the sheet. */}
            <ScrollView style={{ maxHeight: windowHeight * 0.4 }} showsVerticalScrollIndicator={false}>
              <View style={cfStyles.reviewBlock}>
                <Text style={[cfStyles.reviewLabel, { color: c.mutedForeground }]}>Violator</Text>
                <Text style={[cfStyles.reviewValue, { color: c.foreground }]}>
                  {previousCitation?.violator_name}
                </Text>
              </View>

              <View style={cfStyles.reviewBlock}>
                <Text style={[cfStyles.reviewLabel, { color: c.mutedForeground }]}>Violation types</Text>
                {/* The same coloured rows the form above uses, so a glance
                    compares like with like. violation_labels is the fallback
                    for the moment before the types have loaded. */}
                {previousCitation && violationTypes.some((t) => previousCitation.violations.includes(t.id)) ? (
                  <View style={{ marginTop: 4 }}>
                    {violationTypes
                      .filter((t) => previousCitation.violations.includes(t.id))
                      .map((t) => (
                        <View key={t.id} style={[cfStyles.confirmedTypeRow, { backgroundColor: `${t.color}18`, borderColor: t.color }]}>
                          <ViolationIcon code={t.code} icon={t.icon} size={15} color={t.color} />
                          <Text style={[cfStyles.typeLabel, { color: t.color, fontSize: 14 }]}>{displayLabel(t)}</Text>
                        </View>
                      ))}
                  </View>
                ) : (
                  <Text style={[cfStyles.reviewValue, { color: c.foreground }]}>
                    {previousCitation?.violation_labels.join(", ") || "—"}
                  </Text>
                )}
              </View>

              <View style={cfStyles.reviewBlock}>
                <Text style={[cfStyles.reviewLabel, { color: c.mutedForeground }]}>Home barangay</Text>
                <Text style={[cfStyles.reviewValue, { color: c.foreground }]}>
                  {BARANGAY_OPTIONS.find((b) => b.value === previousCitation?.violator_barangay)?.label
                    ?? previousCitation?.violator_barangay
                    ?? "—"}
                </Text>
              </View>

              {!!previousCitation?.notes.trim() && (
                <View style={cfStyles.reviewBlock}>
                  <Text style={[cfStyles.reviewLabel, { color: c.mutedForeground }]}>Notes</Text>
                  <Text style={[cfStyles.reviewValue, { color: c.foreground }]}>{previousCitation.notes}</Text>
                </View>
              )}
            </ScrollView>

            {/* Only when there is something to lose. Editing reuses this one
                form, so opening the filed person's details necessarily clears
                the half-typed next one. */}
            {hasTypedForNext && (
              <View style={[cfStyles.filedBanner, { backgroundColor: c.warningLight, borderColor: c.warning, marginTop: 14, marginBottom: 0 }]}>
                <Feather name="alert-triangle" size={13} color={c.warning} />
                <Text style={[cfStyles.filedBannerText, { color: c.warning }]}>
                  Editing this clears what you have typed in for the next violator.
                </Text>
              </View>
            )}

            <View style={[rStyles.footerBtns, { marginTop: 16, width: "100%" }]}>
              <Pressable onPress={() => setPreviousFileVisible(false)} style={[rStyles.cancelBtn, { borderColor: c.border }]}>
                <Text style={[rStyles.cancelText, { color: c.mutedForeground }]}>Close</Text>
              </Pressable>
              <Pressable onPress={editPreviousFile} style={[rStyles.confirmBtn, { backgroundColor: c.primary }]}>
                <Feather name="edit-2" size={16} color={c.primaryForeground} />
                <Text style={[rStyles.confirmText, { color: c.primaryForeground }]} numberOfLines={1}>Edit this record file</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* The way here is almost always an accidental "Save & add another
          violator" on a scene with only one person. Asked rather than done
          because it resolves the assignment, which the officer cannot undo
          from the app. */}
      <Modal visible={finishConfirmVisible} animationType="fade" transparent onRequestClose={() => setFinishConfirmVisible(false)}>
        <Pressable style={officersStyles.overlay} onPress={() => setFinishConfirmVisible(false)}>
          <Pressable
            style={[officersStyles.sheet, { backgroundColor: c.card, borderColor: c.border }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={rStyles.header}>
              <View style={[rStyles.iconWrap, { backgroundColor: c.successLight }]}>
                <Feather name="check-circle" size={18} color={c.success} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[rStyles.title, { color: c.foreground }]}>Finish without another violator?</Text>
                <Text style={[rStyles.subtitle, { color: c.mutedForeground }]}>
                  {existingCitations.length} record file{existingCitations.length !== 1 ? "s" : ""} filed for this scene
                </Text>
              </View>
            </View>

            <Text style={[cfStyles.reviewValue, { color: c.foreground, marginTop: 14 }]}>
              Nothing new is saved — the empty form is discarded.
            </Text>
            <Text style={[cfStyles.reviewLabel, { color: c.mutedForeground, marginTop: 6, marginBottom: 0 }]}>
              What you have already filed is kept, and this assignment is resolved.
            </Text>

            <View style={[rStyles.footerBtns, { marginTop: 16, width: "100%" }]}>
              <Pressable onPress={() => setFinishConfirmVisible(false)} style={[rStyles.cancelBtn, { borderColor: c.border }]}>
                <Text style={[rStyles.cancelText, { color: c.mutedForeground }]}>Keep adding</Text>
              </Pressable>
              <Pressable onPress={finishWithoutFiling} style={[rStyles.confirmBtn, { backgroundColor: c.primary }]}>
                <Feather name="check-circle" size={16} color={c.primaryForeground} />
                <Text style={[rStyles.confirmText, { color: c.primaryForeground }]}>Finish</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal visible={!!reviewState} animationType="fade" transparent onRequestClose={() => setReviewState(null)}>
        <Pressable style={officersStyles.overlay} onPress={() => setReviewState(null)}>
          <Pressable
            style={[officersStyles.sheet, { backgroundColor: c.card, borderColor: c.border }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={rStyles.header}>
              <View style={[rStyles.iconWrap, { backgroundColor: c.successLight }]}>
                <Feather name="clipboard" size={18} color={c.success} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[rStyles.title, { color: c.foreground }]}>Review record file</Text>
                <Text style={[rStyles.subtitle, { color: c.mutedForeground }]}>
                  {reviewState?.action === "finish" ? "This will resolve the assignment." : "You can file another after this."}
                </Text>
              </View>
            </View>

            {reviewState?.duplicateName && (
              <View style={[cfStyles.filedBanner, { backgroundColor: c.warningLight, borderColor: c.warning, marginTop: 6 }]}>
                <Feather name="alert-triangle" size={13} color={c.warning} />
                <Text style={[cfStyles.filedBannerText, { color: c.warning }]}>
                  A record file for a {reviewState.duplicateName} is already filed on this alert.
                </Text>
              </View>
            )}

            <View style={cfStyles.reviewBlock}>
              <Text style={[cfStyles.reviewLabel, { color: c.mutedForeground }]}>Violator</Text>
              <Text style={[cfStyles.reviewValue, { color: c.foreground }]}>
                {[firstName, middleName, lastName, suffix].filter(Boolean).join(" ")}
              </Text>
            </View>
            <View style={cfStyles.reviewBlock}>
              <Text style={[cfStyles.reviewLabel, { color: c.mutedForeground }]}>Violation types</Text>
              <Text style={[cfStyles.reviewValue, { color: c.foreground }]}>
                {violationTypes
                  .filter((t) => selectedTypeIds.has(t.id))
                  .map(displayLabel)
                  .join(", ")}
              </Text>
            </View>
            <View style={cfStyles.reviewBlock}>
              <Text style={[cfStyles.reviewLabel, { color: c.mutedForeground }]}>Home barangay</Text>
              <Text style={[cfStyles.reviewValue, { color: c.foreground }]}>{selectedBarangayLabel}</Text>
            </View>

            <View style={[rStyles.footerBtns, { marginTop: 16, width: "100%" }]}>
              <Pressable onPress={() => setReviewState(null)} style={[rStyles.cancelBtn, { borderColor: c.border }]}>
                <Text style={[rStyles.cancelText, { color: c.mutedForeground }]}>Cancel</Text>
              </Pressable>
              <Pressable onPress={confirmReview} style={[rStyles.confirmBtn, { backgroundColor: c.primary }]}>
                <Feather name="check-circle" size={16} color={c.primaryForeground} />
                <Text style={[rStyles.confirmText, { color: c.primaryForeground }]}>Confirm</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </Modal>
  );
}

function RecordingPlayer({
  imageUrl,
  videoUrl,
  code,
  camera,
  zone,
  timestamp,
  onBack,
}: {
  imageUrl: string;
  videoUrl: string;
  code: string;
  camera: string | null;
  zone: string;
  timestamp: string;
  /** Given, the player runs edge to edge at the top of the page with the back
   *  button, REC badge and save button drawn over the picture. */
  onBack?: () => void;
}) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const hasVideo = !!videoUrl;
  const [fullscreen, setFullscreen] = useState(false);
  const [fetchFailed, setFetchFailed] = useState(false);
  const [frameRendered, setFrameRendered] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [trackWidth, setTrackWidth] = useState(0);

  // Landscape while fullscreen — a 16:9 clip in a portrait-locked box has no
  // room to breathe, and "contain" would just add huge letterbox bars without
  // this. The single effect (rather than one for enter + one for unmount)
  // means React runs the SAME cleanup — unlockAsync — whether fullscreen
  // toggles off normally or the screen unmounts mid-fullscreen (e.g. the
  // officer backs out), so the app is never left stuck sideways either way.
  useEffect(() => {
    if (fullscreen) {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
      return () => {
        ScreenOrientation.unlockAsync();
      };
    }
    return undefined;
  }, [fullscreen]);

  // null when there's no clip at all, or once a fetch has failed. Flipping
  // fetchFailed back to false on retry hands useVideoPlayer a fresh source
  // identity, so it builds a brand-new player instead of reusing a dead one.
  const source = hasVideo && !fetchFailed ? videoUrl : null;
  const player = useVideoPlayer(source, (p) => {
    p.loop = false;
    p.timeUpdateEventInterval = 0.25;
  });

  const { status } = useEvent(player, "statusChange", { status: player.status });
  const { isPlaying } = useEvent(player, "playingChange", { isPlaying: player.playing });
  const { currentTime } = useEvent(player, "timeUpdate", {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: player.bufferedPosition,
  });
  // sourceLoad fires once metadata has finished loading, independent of
  // timeUpdate (which only ticks during actual playback) — without this,
  // player.duration is populated internally but nothing re-renders this
  // component to show it, so the officer would see 0:00 / 0:00 until play.
  const { duration: loadedDuration } = useEvent(player, "sourceLoad", {
    videoSource: null, duration: 0,
    availableVideoTracks: [], availableSubtitleTracks: [], availableAudioTracks: [],
  });

  useEffect(() => {
    if (status === "error") setFetchFailed(true);
  }, [status]);

  useEffect(() => {
    setFrameRendered(false);
  }, [source]);

  const duration = player.duration || loadedDuration || 0;
  const pct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const fmtSec = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  const togglePlay = () => (player.playing ? player.pause() : player.play());
  const skip = (delta: number) => player.seekBy(delta);
  const seekToRatio = (ratio: number) => {
    if (duration > 0) player.currentTime = Math.min(duration, Math.max(0, ratio * duration));
  };
  const retry = () => setFetchFailed(false);

  const handleSaveClip = async () => {
    if (!hasVideo || saving) return;
    setSaving(true);
    setSaveError("");
    setSaveSuccess(false);
    try {
      // Write-only permission (true) — saving evidence into the gallery never
      // needs to read the officer's existing photos.
      const { granted, canAskAgain } = await MediaLibrary.requestPermissionsAsync(true);
      if (!granted) {
        setSaveError(
          canAskAgain
            ? "Photo library permission is needed to save the clip."
            : "Photo library access is denied. Enable it in Settings to save clips."
        );
        return;
      }

      // Evidence-grade filename: the alert code, not whatever the URL's path
      // happens to end in. Code is already filesystem-safe (ALT-#### —
      // alphanumeric + hyphen), but strip anything else just in case.
      const safeCode = (code || "clip").replace(/[^a-zA-Z0-9_-]/g, "_");
      const destFile = new File(Paths.cache, `${safeCode}.mp4`);
      // Belt-and-suspenders against "destination exists": delete any leftover
      // from a previous save ourselves rather than relying solely on
      // `idempotent` to overwrite cleanly on every platform.
      if (destFile.exists) destFile.delete();
      const downloaded = await File.downloadFileAsync(videoUrl, destFile, { idempotent: true });
      await MediaLibrary.saveToLibraryAsync(downloaded.uri);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 3000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not save the clip.");
    } finally {
      setSaving(false);
    }
  };

  // Stable source object so expo-image never treats a parent re-render as a
  // source change (which would reload the image and flicker).
  const imageSource = useMemo(() => ({ uri: imageUrl }), [imageUrl]);

  const showLoading = hasVideo && !fetchFailed && (status === "idle" || status === "loading") && !frameRendered;
  const showUnavailable = !hasVideo || fetchFailed;
  const showPlayer = hasVideo && !fetchFailed;

  const edge = !fullscreen && !!onBack;

  const content = (
    <>
      <View
        style={[
          rpStyles.imageBox,
          edge && { aspectRatio: undefined, height: 210, borderRadius: 24, overflow: "hidden" },
          fullscreen && rpStyles.imageBoxFullscreen,
        ]}
      >
        <Image source={imageSource} style={[rpStyles.image, { opacity: frameRendered ? 0 : 1 }]} contentFit="cover" />
        {showPlayer && (
          <VideoView
            player={player}
            style={StyleSheet.absoluteFill}
            nativeControls={false}
            contentFit={fullscreen ? "contain" : "cover"}
            onFirstFrameRender={() => setFrameRendered(true)}
          />
        )}
        {showLoading && (
          <View style={rpStyles.centerOverlay}>
            <Spinner size={24} color="#ffffff" track="rgba(255,255,255,0.28)" label="Loading video" />
          </View>
        )}
        {showUnavailable && (
          <View style={rpStyles.centerOverlay}>
            <Feather name="video-off" size={18} color="rgba(255,255,255,0.85)" />
            <Text style={rpStyles.unavailableText}>Video unavailable</Text>
            {hasVideo && (
              <Pressable onPress={retry} style={rpStyles.retryBtn} hitSlop={8}>
                <Feather name="refresh-cw" size={12} color="#fff" />
                <Text style={rpStyles.retryText}>Retry</Text>
              </Pressable>
            )}
          </View>
        )}
        {edge ? (
          <>
            <View style={[rpStyles.edgeTop, { paddingTop: 12, justifyContent: "flex-end" }]}>
              <Pressable
                onPress={handleSaveClip}
                disabled={!hasVideo || saving}
                style={[rpStyles.roundBtn, !hasVideo && { opacity: 0.4 }]}
                accessibilityLabel="Save clip"
                hitSlop={6}
              >
                {saving ? <Spinner size={16} color="#fff" label="Saving clip" /> : <Feather name="download" size={16} color="#fff" />}
              </Pressable>
            </View>
            {showPlayer && (
              <Pressable onPress={togglePlay} style={rpStyles.bigPlay} accessibilityLabel={isPlaying ? "Pause" : "Play"}>
                <Feather name={isPlaying ? "pause" : "play"} size={24} color="#18181b" style={isPlaying ? undefined : { marginLeft: 3 }} />
              </Pressable>
            )}
            <View style={rpStyles.edgeBottom}>
              <Pressable
                onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
                onPress={(e) => { if (showPlayer && trackWidth > 0) seekToRatio(e.nativeEvent.locationX / trackWidth); }}
                style={rpStyles.edgeTrack}
                hitSlop={{ top: 10, bottom: 10 }}
              >
                <View style={[rpStyles.edgeFill, { width: `${pct}%` }]} />
              </Pressable>
              <View style={rpStyles.edgeTimes}>
                <Text style={rpStyles.edgeTime}>{fmtSec(currentTime)} / {fmtSec(duration)}</Text>
                {!!saveError && <Text style={rpStyles.edgeError} numberOfLines={1}>{saveError}</Text>}
                {saveSuccess && <Text style={rpStyles.edgeOk}>Saved to gallery</Text>}
                <Pressable onPress={() => setFullscreen(true)} hitSlop={8} accessibilityLabel="Fullscreen">
                  <Feather name="maximize" size={14} color="rgba(255,255,255,0.85)" />
                </Pressable>
              </View>
            </View>
          </>
        ) : (
          <>
            <View style={rpStyles.topOverlay}>
              <View style={rpStyles.recRow}>
                <View style={rpStyles.recBadge}>
                  <Text style={rpStyles.recText}>● REC</Text>
                </View>
                <Text style={rpStyles.overlayMono}>{camera ?? "—"}</Text>
              </View>
              <Text style={rpStyles.overlayMono}>{formatDate(timestamp)}</Text>
            </View>
            {!!zone && <Text style={rpStyles.zoneLabel}>{zone}</Text>}
          </>
        )}
      </View>
      {!edge && <View style={[rpStyles.controls, { backgroundColor: c.card }]}>
        <Pressable
          onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
          onPress={(e) => { if (showPlayer && trackWidth > 0) seekToRatio(e.nativeEvent.locationX / trackWidth); }}
          style={[rpStyles.progressTrack, { backgroundColor: c.border }]}
        >
          <View style={[rpStyles.progressFill, { width: `${pct}%`, backgroundColor: c.primary }]} />
        </Pressable>
        <View style={rpStyles.controlsRow}>
          <View style={rpStyles.controlsLeft}>
            <Pressable onPress={() => skip(-5)} hitSlop={8} disabled={!showPlayer}>
              <Feather name="rotate-ccw" size={15} color={c.mutedForeground} />
            </Pressable>
            <Pressable onPress={togglePlay} disabled={!showPlayer}
              style={[rpStyles.playPauseBtn, { backgroundColor: showPlayer ? c.primary : c.border }]}>
              <Feather name={isPlaying ? "pause" : "play"} size={13} color="#0c0f16" style={isPlaying ? undefined : { marginLeft: 1.5 }} />
            </Pressable>
            <Pressable onPress={() => skip(5)} hitSlop={8} disabled={!showPlayer}>
              <Feather name="rotate-cw" size={15} color={c.mutedForeground} />
            </Pressable>
            <Text style={[rpStyles.timeText, { color: c.mutedForeground }]}>{fmtSec(currentTime)} / {fmtSec(duration)}</Text>
          </View>
          <View style={rpStyles.controlsRight}>
            <Pressable onPress={() => setFullscreen((f) => !f)} hitSlop={8}>
              <Feather name={fullscreen ? "minimize" : "maximize"} size={14} color={c.mutedForeground} />
            </Pressable>
            <Pressable onPress={handleSaveClip} disabled={!hasVideo || saving} style={rpStyles.saveClipBtn} hitSlop={8}>
              {saving
                ? <Spinner size={14} color={c.mutedForeground} label="Saving clip" />
                : <Feather name="download" size={11} color={hasVideo ? c.mutedForeground : c.border} />}
              <Text style={[rpStyles.saveClipText, { color: hasVideo ? c.mutedForeground : c.border }]}>Save clip</Text>
            </Pressable>
          </View>
        </View>
        {!!saveError && <Text style={rpStyles.saveErrorText}>{saveError}</Text>}
        {saveSuccess && <Text style={rpStyles.saveSuccessText}>Saved to gallery</Text>}
      </View>}
    </>
  );

  if (fullscreen) {
    return (
      <Modal visible transparent animationType="fade" onRequestClose={() => setFullscreen(false)}>
        <View style={rpStyles.fullscreenBackdrop}>
          <View style={rpStyles.fullscreenWrap}>{content}</View>
        </View>
      </Modal>
    );
  }

  return <View style={edge ? { paddingHorizontal: 20 } : rpStyles.wrap}>{content}</View>;
}

const rpStyles = StyleSheet.create({
  wrap: { borderRadius: 18, overflow: "hidden" },
  imageBox: { width: "100%", aspectRatio: 16 / 9, backgroundColor: "#000", position: "relative" },
  imageBoxFullscreen: { aspectRatio: undefined, flex: 1 },
  image: { width: "100%", height: "100%" },
  topOverlay: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 10, paddingVertical: 8 },
  recRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  recBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4, backgroundColor: "rgba(239,68,68,0.85)" },
  recText: { color: "#fff", fontSize: 11, fontFamily: "Inter_600SemiBold" },
  overlayMono: { color: "rgba(255,255,255,0.8)", fontSize: 11, fontFamily: "Inter_500Medium" },
  zoneLabel: { position: "absolute", bottom: 34, left: 10, color: "rgba(255,255,255,0.8)", fontSize: 11, fontFamily: "Inter_500Medium" },
  controls: { paddingHorizontal: 14, paddingVertical: 10, gap: 8 },
  progressTrack: { height: 4, borderRadius: 2, position: "relative" },
  progressFill: { position: "absolute", left: 0, top: 0, height: "100%", borderRadius: 2 },
  centerOverlay: { ...StyleSheet.absoluteFillObject, alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: "rgba(0,0,0,0.25)" },
  unavailableText: { color: "rgba(255,255,255,0.85)", fontSize: 11, fontFamily: "Inter_500Medium" },
  retryBtn: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12, backgroundColor: "rgba(255,255,255,0.15)" },
  retryText: { color: "#fff", fontSize: 11, fontFamily: "Inter_600SemiBold" },
  saveErrorText: { color: "#ef4444", fontSize: 11, fontFamily: "Inter_500Medium" },
  saveSuccessText: { color: "#10b981", fontSize: 11, fontFamily: "Inter_500Medium" },
  controlsRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  controlsLeft: { flexDirection: "row", alignItems: "center", gap: 12 },
  controlsRight: { flexDirection: "row", alignItems: "center", gap: 14 },
  playPauseBtn: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  timeText: { fontSize: 11, fontFamily: "Inter_500Medium" },
  saveClipBtn: { flexDirection: "row", alignItems: "center", gap: 4 },
  saveClipText: { fontSize: 11, fontFamily: "Inter_500Medium" },
  edgeTop: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16 },
  roundBtn: { width: 36, height: 36, borderRadius: 18, backgroundColor: "rgba(0,0,0,0.45)", alignItems: "center", justifyContent: "center" },
  recPill: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "55%", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: "rgba(0,0,0,0.45)" },
  recDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#f43f5e" },
  recPillText: { color: "#fff", fontSize: 11, fontFamily: "Inter_700Bold", letterSpacing: 0.3 },
  bigPlay: { position: "absolute", alignSelf: "center", top: "50%", marginTop: -4, width: 56, height: 56, borderRadius: 28, backgroundColor: "rgba(255,255,255,0.92)", alignItems: "center", justifyContent: "center" },
  edgeBottom: { position: "absolute", left: 16, right: 16, bottom: 12, gap: 6 },
  edgeTrack: { height: 6, borderRadius: 3, backgroundColor: "rgba(255,255,255,0.25)", overflow: "hidden" },
  edgeFill: { height: "100%", borderRadius: 3, backgroundColor: "#fff" },
  edgeTimes: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  edgeTime: { color: "rgba(255,255,255,0.8)", fontSize: 11, fontFamily: "Inter_600SemiBold" },
  edgeError: { flex: 1, color: "#fca5a5", fontSize: 11, fontFamily: "Inter_500Medium" },
  edgeOk: { flex: 1, color: "#6ee7b7", fontSize: 11, fontFamily: "Inter_500Medium" },
  fullscreenBackdrop: { flex: 1, backgroundColor: "#000", justifyContent: "center" },
  // Explicit black here too (not just the backdrop) so nothing between the
  // video's own letterbox and the Modal's edge can show var(--card)/white
  // through a gap — e.g. safe-area insets in landscape that imageBox alone
  // wouldn't cover.
  fullscreenWrap: { flex: 1, backgroundColor: "#000" },
});

export default function AssignmentDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { getAssignment, acceptAssignment, resolveAssignment, dismissAssignment, requestReassignment } = useAssignments();
  const { officer } = useAuth();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const assignment = getAssignment(id ?? "");
  const [dismissModalVisible, setDismissModalVisible] = useState(false);
  const [resolveModalVisible, setResolveModalVisible] = useState(false);
  const [reassignConfirmVisible, setReassignConfirmVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showAllOfficers, setShowAllOfficers] = useState(false);
  const [tip, setTip] = useState<"status" | "object" | null>(null);
  const [dtab, setDtab] = useState<"details" | "ai" | "assigned">("details");
  const [citationsForAlert, setCitationsForAlert] = useState<api.ApiCitation[]>([]);
  // The citation the sheet is correcting, or null when filing a new one.
  const [editingCitation, setEditingCitation] = useState<api.ApiCitation | null>(null);


  // Sourced from the server (not local state) so a partially-filed scene —
  // two of four cited, app closed and reopened — still shows "2 filed"
  // instead of resetting to zero.
  const refreshCitations = useCallback(async () => {
    if (!assignment) return;
    try {
      const res = await api.getCitations({ alert: String(assignment.dbId) });
      setCitationsForAlert(Array.isArray(res) ? res : res.results);
    } catch {
      // Non-fatal — the filed-count is a convenience, not required to act on the assignment.
    }
  }, [assignment?.dbId]);

  useEffect(() => {
    refreshCitations();
  }, [refreshCitations]);

  if (!assignment) {
    return (
      <View style={[styles.root, { backgroundColor: c.background, justifyContent: "center", alignItems: "center" }]}>
        <Feather name="alert-circle" size={40} color={c.mutedForeground} />
        <Text style={[styles.notFound, { color: c.mutedForeground }]}>Assignment not found</Text>
      </View>
    );
  }

  const isUnassigned = assignment.status === "active";
  // Somebody has closed this incident — resolved, or dismissed as a false
  // alarm. The citation is the record of it from here on, so corrections stop.
  // Mirrors CanEditOwnOpenCitation on the server, which is what actually
  // enforces it; this only keeps the UI from offering what would be refused.
  const sceneClosed = assignment.status === "resolved" || assignment.status === "acknowledged";
  const isMine = officer?.officerId != null && assignment.assignedOfficerIds.includes(officer.officerId);
  const canAct = (isUnassigned || isMine) && assignment.status !== "resolved" && assignment.status !== "acknowledged";
  const isClosed = assignment.status === "resolved" || assignment.status === "acknowledged";

  // A reassignment request is surfaced ahead of a plain "Pending"/active
  // alert nobody has ever touched — amber/orange, not the red "Unassigned"
  // uses, so the two read as different situations at a glance.
  const statusColor = assignment.needsReassignment
    ? c.warning
    : assignment.status === "active" ? c.danger : isClosed ? c.mutedForeground : c.primary;
  const statusLabel = assignment.needsReassignment ? "Needs Reassignment" : STATUS_DISPLAY[assignment.status];

  const handleAccept = async () => {
    if (!officer) return;
    setBusy(true);
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    try {
      await acceptAssignment(assignment.id);
    } finally {
      setBusy(false);
    }
  };

  const handleFinished = async () => {
    setBusy(true);
    try {
      await resolveAssignment(assignment.id);
      setResolveModalVisible(false);
      router.back();
    } finally {
      setBusy(false);
    }
  };

  const handleDismissConfirm = async (reason: string) => {
    if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    setBusy(true);
    try {
      await dismissAssignment(assignment.id, reason);
      setDismissModalVisible(false);
      router.back();
    } finally {
      setBusy(false);
    }
  };

  const handleRequestReassignment = async () => {
    if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    setBusy(true);
    try {
      await requestReassignment(assignment.id);
      setReassignConfirmVisible(false);
      router.back();
    } finally {
      setBusy(false);
    }
  };

  // The AI checker's verdict as one word for the Info tiles. Never changes the
  // official Status; absent entirely for a violation with no checker.
  const aiCheck = assignment.ai
    ? assignment.ai.state === "done"
      ? assignment.ai.badge.code === "supports"
        ? { text: "Agrees", color: c.closed }
        : { text: "Disagrees", color: c.scheme === "dark" ? "#f59e0b" : "#b45309" }
      : { text: assignment.ai.state === "pending" ? "Checking" : "—", color: c.mutedForeground }
    : null;

  const tabs: { key: "details" | "ai" | "assigned"; label: string }[] = [
    { key: "details", label: "Details" },
    ...(assignment.ai ? [{ key: "ai" as const, label: "AI context" }] : []),
    { key: "assigned", label: "Assigned" },
  ];
  const activeTab = tabs.some((t) => t.key === dtab) ? dtab : "details";
  const hasMedia = !!assignment.imageUrl || !!assignment.videoUrl;
  const initialsOf = (name: string) =>
    name.split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();

  return (
    <View style={[styles.root, { backgroundColor: c.background }]}>
      <AutoScrollView
        contentContainerStyle={{ paddingBottom: insets.bottom + (canAct ? 104 : 32) }}
        bounces={false}
        overScrollMode="never"
      >
        <View style={[styles.pageHeader, { paddingTop: insets.top + 8, borderBottomColor: c.border }]}>
          <Pressable
            onPress={() => router.back()}
            accessibilityLabel="Back"
            style={[styles.rowIcon, { backgroundColor: c.card, borderWidth: 1, borderColor: c.border, borderRadius: 18 }]}
          >
            <Feather name="chevron-left" size={20} color={c.foreground} />
          </Pressable>
          <Text style={{ color: c.foreground, fontSize: 15, fontFamily: "PlusJakartaSans_700Bold" }}>Alert Details</Text>
          <View style={{ width: 36 }} />
        </View>
        {hasMedia && (
          <View style={{ paddingTop: 16 }}>
            <RecordingPlayer
              imageUrl={assignment.imageUrl}
              videoUrl={assignment.videoUrl}
              code={assignment.code}
              camera={assignment.cameraCode}
              zone={assignment.location}
              timestamp={assignment.dispatchedAt}
              onBack={() => router.back()}
            />
          </View>
        )}

        <View style={{ paddingHorizontal: 20, paddingTop: 16, gap: 16 }}>
          <View>
            <View style={styles.metaRow}>
              <Text style={[styles.infoLabel, { color: c.mutedForeground, flex: 1 }]} numberOfLines={1}>
                <Text style={{ color: c.foreground, fontFamily: "Inter_700Bold" }}>{assignment.code}</Text>
                {`  ·  ${formatDate(assignment.dispatchedAt)}`}
              </Text>
              <View style={[styles.statusChip, { backgroundColor: `${statusColor}22` }]}>
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: statusColor }} />
                <Text style={{ color: statusColor, fontSize: 11, fontFamily: "Inter_700Bold" }}>{statusLabel}</Text>
              </View>
            </View>
            <Text style={[styles.violationType, { color: c.foreground, marginTop: 6, fontFamily: "PlusJakartaSans_800ExtraBold", fontSize: 22 }]}>
              {assignment.violationType.label}
            </Text>
          </View>

          {/* Closing banner: who dismissed / resolved it, when, and why */}
          {isClosed && (
            <View style={[styles.closedBanner, {
              backgroundColor: assignment.status === "acknowledged" ? "rgba(244,63,94,0.10)" : "rgba(16,185,129,0.10)",
              borderColor: assignment.status === "acknowledged" ? "rgba(244,63,94,0.35)" : "rgba(16,185,129,0.4)",
            }]}>
              <Feather
                name={assignment.status === "acknowledged" ? "x" : "check"}
                size={15}
                color={assignment.status === "acknowledged" ? "#e11d48" : "#059669"}
                style={{ marginTop: 3 }}
              />
              <View style={{ flex: 1 }}>
                <Text style={[styles.closedTitle, { color: c.foreground }]}>
                  {assignment.status === "acknowledged" ? "Dismissed" : "Resolved"}
                </Text>
                {(!!assignment.reviewedBy || !!assignment.reviewedAt) && (
                  <Text style={[styles.closedMeta, { color: c.mutedForeground }]}>
                    {[assignment.reviewedBy ? `by ${assignment.reviewedBy}` : "",
                      assignment.reviewedAt ? formatDate(assignment.reviewedAt) : ""].filter(Boolean).join(" · ")}
                  </Text>
                )}
                <Text style={[styles.closedBody, { color: c.foreground }]}>
                  {assignment.status === "acknowledged"
                    ? (assignment.notes || "No reason provided.")
                    : (assignment.citationIssued ? "Record file filed" : "No record file")}
                </Text>
              </View>
            </View>
          )}

          {/* INFO: the three facts an officer reads first, then what happened.
              Status is a word, never a number; tap an (i) for what it means. */}
          <View style={[styles.card, { backgroundColor: c.card, borderColor: c.border }]}>
            <Text style={[styles.eyebrow, { color: c.mutedForeground }]}>Info</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <View style={[styles.infoTile, { backgroundColor: c.background, borderColor: c.border }]}>
                <View style={styles.cardTitleRow}>
                  <Text style={[styles.infoLabel, { color: c.mutedForeground }]}>Status</Text>
                  <Pressable onPress={() => setTip(tip === "status" ? null : "status")} hitSlop={8}>
                    <Feather name="info" size={12} color={c.mutedForeground} />
                  </Pressable>
                </View>
                <View style={{ flexDirection: "row" }}>
                  <LevelPill label={assignment.levelLabel} />
                </View>
              </View>
              <View style={[styles.infoTile, { backgroundColor: c.background, borderColor: c.border }]}>
                <View style={styles.cardTitleRow}>
                  <Text style={[styles.infoLabel, { color: c.mutedForeground }]}>Object conf</Text>
                  <Pressable onPress={() => setTip(tip === "object" ? null : "object")} hitSlop={8}>
                    <Feather name="info" size={12} color={c.mutedForeground} />
                  </Pressable>
                </View>
                <Text style={[styles.bigValue, { marginTop: 2, color: assignment.objectConfidence != null ? assignment.violationType.color : c.foreground }]}>
                  {assignment.objectConfidence != null ? `${Math.round(assignment.objectConfidence * 100)}%` : "—"}
                </Text>
              </View>
              {aiCheck && (
                <View style={[styles.infoTile, { backgroundColor: c.background, borderColor: c.border }]}>
                  <Text style={[styles.infoLabel, { color: c.mutedForeground }]}>AI check</Text>
                  <Text style={[styles.bigValue, { marginTop: 2, color: aiCheck.color }]}>{aiCheck.text}</Text>
                </View>
              )}
              <View style={[styles.infoTile, { backgroundColor: c.background, borderColor: c.border }]}>
                <Text style={[styles.infoLabel, { color: c.mutedForeground }]}>Officers</Text>
                <Text style={[styles.bigValue, { marginTop: 2, color: c.foreground }]} numberOfLines={1}>
                  {assignment.assignedOfficerNames.length} assigned
                </Text>
              </View>
            </View>
            <Text style={[styles.description, { color: c.foreground, fontSize: 14 }]}>{assignment.description}</Text>
          </View>

          {tip && (
            <View style={[styles.card, { backgroundColor: c.card, borderColor: c.foreground }]}>
              <Text style={[styles.evidenceText, { color: c.foreground }]}>
                {tip === "status"
                  ? "Shows how strongly the detected evidence points to a violation. It's based only on what the system detected (objects, movement, duration, and time), not on the AI.\n\nMonitoring: An object or indicator linked to a violation was identified or noticed. Watch the scene.\nPossible: Some signs of a violation, but not enough to be sure. Review the alert before acting.\nLikely: Strong evidence of a violation. Review and respond."
                  : "How certain the YOLOv8 model detected the respective object of the violation."}
              </Text>
            </View>
          )}

          {/* Citations filed so far — the officer's working memory for a multi-person scene */}
          {citationsForAlert.length > 0 && (
            <View style={[styles.card, { backgroundColor: c.card, borderColor: c.border }]}>
              <Text style={[styles.cardLabel, { color: c.foreground }]}>
                Record files filed ({citationsForAlert.length})
              </Text>
              <View style={{ gap: 8 }}>
                {citationsForAlert.map((cit) => {
                  // Tappable only when the server would actually accept the edit
                  // (CanEditOwnOpenCitation): your own citation, on an alert
                  // nobody has closed yet.
                  const canEdit = cit.officer === (officer?.officerId ?? null) && !sceneClosed;
                  const Row = canEdit ? Pressable : View;
                  return (
                    <Row
                      key={cit.id}
                      {...(canEdit
                        ? {
                            onPress: () => { setEditingCitation(cit); setResolveModalVisible(true); },
                            accessibilityRole: "button" as const,
                            accessibilityLabel: `Edit the record file for ${cit.violator_name}`,
                          }
                        : {})}
                      style={[officersStyles.row, { backgroundColor: c.secondary, borderColor: c.border }]}
                    >
                      <View style={[officersStyles.avatar, { backgroundColor: c.successLight }]}>
                        <Feather name="file-text" size={12} color={c.success} />
                      </View>
                      <Text style={[officersStyles.name, { color: c.foreground }]}>{cit.violator_name}</Text>
                      {canEdit && <Feather name="edit-2" size={13} color={c.mutedForeground} />}
                    </Row>
                  );
                })}
              </View>
              {!sceneClosed && (
                <Text style={[styles.infoLabel, { color: c.mutedForeground }]}>Tap a name to correct it</Text>
              )}
            </View>
          )}

          {/* Details | AI context | Assigned */}
          <View style={[styles.tabsBar, { backgroundColor: c.card, borderColor: c.border }]}>
            {tabs.map((t) => {
              const on = t.key === activeTab;
              return (
                <Pressable
                  key={t.key}
                  onPress={() => setDtab(t.key)}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  style={[styles.tabBtn, { backgroundColor: on ? c.primary : "transparent" }]}
                >
                  <Text style={{ fontSize: 12, fontFamily: "Inter_700Bold", color: on ? c.primaryForeground : c.mutedForeground }}>
                    {t.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {activeTab === "details" && (
            <View style={[styles.card, { backgroundColor: c.card, borderColor: c.border, padding: 0, gap: 0, overflow: "hidden" }]}>
              {[
                {
                  icon: "map-pin" as const,
                  label: assignment.hasAddress ? "Address" : "Zone / Camera",
                  value: assignment.location,
                },
                ...(assignment.hasAddress && assignment.cameraName
                  ? [{ icon: "camera" as const, label: "Camera source", value: assignment.cameraName }]
                  : []),
                {
                  icon: "clock" as const,
                  label: "Detected",
                  value: `${formatDate(assignment.dispatchedAt)} · ${timeSince(assignment.dispatchedAt)}`,
                },
              ].map((row, i) => (
                <View
                  key={row.label}
                  style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: c.border }}
                >
                  <View style={[styles.rowIcon, { backgroundColor: c.background }]}>
                    <Feather name={row.icon} size={16} color={c.foreground} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.infoLabel, { color: c.mutedForeground }]}>{row.label}</Text>
                    <Text style={[styles.infoValue, { color: c.foreground, marginTop: 0 }]}>{row.value}</Text>
                  </View>
                </View>
              ))}
            </View>
          )}

          {/* AI context: what a local vision model saw. Marked AI-generated, dashed border. It
              never changes the Status above. Only offered when this violation has a checker. */}
          {activeTab === "ai" && assignment.ai && (
            <View style={{ gap: 12 }}>
              <View style={[styles.card, { backgroundColor: c.card, borderColor: c.border }]}>
                <View style={styles.aiHeader}>
                  <Text style={[styles.cardLabel, { color: c.foreground }]}>AI context</Text>
                  <Text style={[styles.aiNote, { color: c.mutedForeground }]}>AI-generated · may be wrong</Text>
                </View>
                {assignment.ai?.state === "done" ? (
                  <>
                    <View style={[styles.aiPill, { marginTop: 0, backgroundColor: assignment.ai.badge.code === "ordinary" ? "rgba(245,158,11,0.16)" : assignment.ai.badge.code === "supports" ? "rgba(16,185,129,0.14)" : "rgba(100,116,139,0.14)" }]}>
                      <Text style={[styles.aiPillText, { color: assignment.ai.badge.code === "ordinary" ? "#b45309" : assignment.ai.badge.code === "supports" ? "#047857" : c.mutedForeground }]}>
                        {assignment.ai.badge.text}
                        {assignment.ai.confidence ? ` · ${assignment.ai.confidence} confidence` : ""}
                      </Text>
                    </View>
                    {assignment.ai.observations ? (
                      <Text style={[styles.aiReason, { color: c.foreground }]}>
                        &ldquo;{assignment.ai.observations}&rdquo;
                      </Text>
                    ) : null}
                  </>
                ) : (
                  <Text style={[styles.aiReason, { color: c.mutedForeground }]}>
                    {assignment.ai?.state === "pending" ? "AI is checking this event…" : "AI context unavailable"}
                  </Text>
                )}
              </View>

              {/* Status with AI context: a suggestion only. The official Status does not change. */}
              <View style={[styles.card, styles.aiCard, { backgroundColor: c.card, borderColor: c.border }]}>
                <View style={styles.aiHeader}>
                  <Text style={[styles.cardLabel, { color: c.foreground }]}>Status with AI context</Text>
                  <Text style={[styles.aiNote, { color: c.mutedForeground }]}>suggestion only</Text>
                </View>
                <SuggestedStatus assignment={assignment} muted={c.mutedForeground} />
              </View>
            </View>
          )}

          {activeTab === "assigned" && (
            <View style={{ gap: 12 }}>
              <View style={[styles.card, { backgroundColor: c.card, borderColor: c.border, padding: 0, gap: 0, overflow: "hidden" }]}>
                {assignment.assignedOfficerNames.length === 0 ? (
                  <Text style={[styles.infoValue, { color: c.mutedForeground, margin: 16 }]}>None assigned</Text>
                ) : (
                  assignment.assignedOfficerNames.map((name, i) => {
                    const you = !!officer?.name && name === officer.name;
                    return (
                      <View
                        key={name}
                        style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: c.border }}
                      >
                        <View style={[styles.initialsAvatar, { backgroundColor: c.scheme === "dark" ? "#194756" : "#0e2a33" }]}>
                          <Text style={{ color: "#fff", fontSize: 12, fontFamily: "PlusJakartaSans_700Bold" }}>{initialsOf(name)}</Text>
                        </View>
                        <Text style={[styles.infoValue, { color: c.foreground, marginTop: 0, flex: 1 }]} numberOfLines={1}>{name}</Text>
                        <View style={[styles.statusChip, { backgroundColor: you ? c.closedSoft : c.background }]}>
                          <Text style={{ fontSize: 10.5, fontFamily: "Inter_700Bold", color: you ? c.closed : c.mutedForeground }}>
                            {you ? "You" : "Assigned"}
                          </Text>
                        </View>
                      </View>
                    );
                  })
                )}
              </View>

              {/* Can't attend after all (emergency, conflicting call, etc.) — asks
                  off the alert without a dispatcher's approval. */}
              {isMine && !sceneClosed && (
                <Pressable
                  onPress={() => setReassignConfirmVisible(true)}
                  disabled={busy}
                  style={({ pressed }) => [
                    styles.reassignBtn,
                    { borderColor: c.warning, opacity: pressed || busy ? 0.7 : 1 },
                  ]}
                >
                  <Feather name="repeat" size={15} color={c.warning} />
                  <Text style={[styles.reassignBtnText, { color: c.warning }]}>Request Reassignment</Text>
                </Pressable>
              )}
            </View>
          )}
        </View>
      </AutoScrollView>

      <Modal visible={showAllOfficers} animationType="fade" transparent onRequestClose={() => setShowAllOfficers(false)}>
        <Pressable style={officersStyles.overlay} onPress={() => setShowAllOfficers(false)}>
          <Pressable style={[officersStyles.sheet, { backgroundColor: c.card, borderColor: c.border }]} onPress={(e) => e.stopPropagation()}>
            <View style={officersStyles.header}>
              <View style={[officersStyles.iconWrap, { backgroundColor: c.successLight }]}>
                <Feather name="shield" size={16} color={c.success} />
              </View>
              <Text style={[officersStyles.title, { color: c.foreground }]}>
                Assigned Officers ({assignment.assignedOfficerNames.length})
              </Text>
              <Pressable onPress={() => setShowAllOfficers(false)} style={[officersStyles.closeBtn, { backgroundColor: c.secondary }]}>
                <Feather name="x" size={14} color={c.mutedForeground} />
              </Pressable>
            </View>
            <View style={{ gap: 8 }}>
              {assignment.assignedOfficerNames.map((name) => (
                <View key={name} style={[officersStyles.row, { backgroundColor: c.secondary, borderColor: c.border }]}>
                  <View style={[officersStyles.avatar, { backgroundColor: c.successLight }]}>
                    <Text style={{ color: c.success, fontSize: 11, fontFamily: "Inter_600SemiBold" }}>{name[0]}</Text>
                  </View>
                  <Text style={[officersStyles.name, { color: c.foreground }]}>{name}</Text>
                </View>
              ))}
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {canAct && (
        <View
          style={[
            styles.actionBar,
            { backgroundColor: c.card, borderTopColor: c.border, paddingBottom: insets.bottom + (Platform.OS === "web" ? 16 : 10) },
          ]}
        >
          {isMine && (
            <Pressable
              onPress={() => setDismissModalVisible(true)}
              disabled={busy}
              style={({ pressed }) => [styles.dismissBtn, { borderColor: c.destructive + "59", backgroundColor: c.urgentSoft, opacity: pressed || busy ? 0.7 : 1 }]}
            >
              <Feather name="x" size={16} color={c.destructive} />
              <Text style={[styles.dismissBtnText, { color: c.destructive }]}>Dismiss</Text>
            </Pressable>
          )}

          <Pressable
            onPress={isUnassigned ? handleAccept : () => { setEditingCitation(null); setResolveModalVisible(true); }}
            disabled={busy}
            style={({ pressed }) => [
              styles.advanceBtn,
              { backgroundColor: isUnassigned ? c.primary : c.success, opacity: pressed || busy ? 0.85 : 1 },
            ]}
          >
            {busy ? (
              <Spinner
                size={20}
                color={isUnassigned ? c.primaryForeground : "#ffffff"}
                track="rgba(255,255,255,0.3)"
              />
            ) : (
              <>
                <Feather
                  name={isUnassigned ? "log-in" : "check-circle"}
                  size={18}
                  color={isUnassigned ? c.primaryForeground : "#ffffff"}
                />
                <Text style={[styles.advanceBtnText, isUnassigned && { color: c.primaryForeground }]}>
                  {isUnassigned
                    ? "Accept Assignment"
                    : citationsForAlert.length > 0
                      ? `Resolve · ${citationsForAlert.length} filed`
                      : "Mark Resolved"}
                </Text>
              </>
            )}
          </Pressable>
        </View>
      )}

      <DismissModal visible={dismissModalVisible} onClose={() => setDismissModalVisible(false)} onConfirm={handleDismissConfirm} />

      <Modal visible={reassignConfirmVisible} animationType="fade" transparent onRequestClose={() => setReassignConfirmVisible(false)}>
        <Pressable style={officersStyles.overlay} onPress={() => setReassignConfirmVisible(false)}>
          <Pressable
            style={[officersStyles.sheet, { backgroundColor: c.card, borderColor: c.border }]}
            onPress={(e) => e.stopPropagation()}
          >
            <View style={rStyles.header}>
              <View style={[rStyles.iconWrap, { backgroundColor: c.warningLight }]}>
                <Feather name="repeat" size={18} color={c.warning} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[rStyles.title, { color: c.foreground }]}>Request Reassignment?</Text>
                <Text style={[rStyles.subtitle, { color: c.mutedForeground }]}>
                  Are you sure you want this Reassigned?
                </Text>
              </View>
            </View>

            <Text style={[cfStyles.reviewValue, { color: c.foreground, marginTop: 14 }]}>
              You will be taken off this assignment and it will be flagged for a dispatcher to reassign.
            </Text>

            <View style={[rStyles.footerBtns, { marginTop: 16, width: "100%" }]}>
              <Pressable onPress={() => setReassignConfirmVisible(false)} disabled={busy} style={[rStyles.cancelBtn, { borderColor: c.border }]}>
                <Text style={[rStyles.cancelText, { color: c.mutedForeground }]}>Cancel</Text>
              </Pressable>
              <Pressable onPress={handleRequestReassignment} disabled={busy} style={[rStyles.confirmBtn, { backgroundColor: c.warning }]}>
                {busy ? (
                  <Spinner size={16} color={c.warningForeground} track={c.warningForeground + "33"} />
                ) : (
                  <>
                    <Feather name="repeat" size={16} color={c.warningForeground} />
                    <Text style={[rStyles.confirmText, { color: c.warningForeground }]}>Yes, Reassign</Text>
                  </>
                )}
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
      <ResolveModal
        key={assignment.dbId}
        visible={resolveModalVisible}
        assignment={assignment}
        officerId={officer?.officerId ?? null}
        officerName={officer?.name ?? ""}
        existingCitations={citationsForAlert}
        editing={editingCitation}
        onEditPrevious={(cit) => setEditingCitation(cit)}
        onClose={() => { setResolveModalVisible(false); setEditingCitation(null); }}
        onFiled={refreshCitations}
        onFinished={handleFinished}
      />
    </View>
  );
}

const rStyles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: "flex-end" },
  overlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.6)" },
  // No height here — it's set per-instance where used (a definite `height`,
  // not maxHeight: see ResolveModal, which needs a definite parent size for
  // its ScrollView's flex: 1 to resolve against).
  sheet: { borderTopLeftRadius: 28, borderTopRightRadius: 28, borderWidth: 1, borderBottomWidth: 0, paddingHorizontal: 20, paddingBottom: 36 },
  handle: { width: 40, height: 4, borderRadius: 2, alignSelf: "center", marginTop: 12, marginBottom: 8 },
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
  iconWrap: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 16, fontFamily: "Inter_700Bold" },
  subtitle: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  closeBtn: { width: 32, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  footerBtns: { flexDirection: "row", gap: 10 },
  cancelBtn: { paddingHorizontal: 18, paddingVertical: 13, borderRadius: 12, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  cancelText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  confirmBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 13, borderRadius: 12 },
  confirmText: { color: "#fff", fontSize: 14, fontFamily: "Inter_600SemiBold" },
});

/** The level labels the pill can draw. This was a lookup into the PILL
 *  colour table; the colours now come from the palette inside LevelPill,
 *  so the set of known labels has to be stated on its own. */
const LEVELS = new Set(["Monitoring", "Possible", "Likely"]);

function LevelPill({ label }: { label?: string | null }) {
  const c = useColors();
  // Read from the palette rather than a module-level constant, which is
  // what pinned these three pills to the same hexes in both themes.
  const st =
    label === "Likely"
      ? { color: c.urgent, bg: c.urgentSoft }
      : label === "Possible"
        ? { color: c.pending, bg: c.pendingSoft }
        : { color: c.mutedForeground, bg: c.muted };
  return (
    <View style={{ backgroundColor: st.bg, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 }}>
      <Text style={{ color: st.color, fontSize: 12, fontFamily: "Inter_600SemiBold" }}>{label || "—"}</Text>
    </View>
  );
}

// "Likely → Possible (suggested) — AI sees ordinary activity" as: old status struck through, arrow,
// suggested status pill, and the reason in grey.
function SuggestedStatus({ assignment, muted }: { assignment: Assignment; muted: string }) {
  const ai = assignment.ai;
  const sug = ai?.suggestion;
  const text = ai?.state === "pending" ? "AI context pending…" : (sug?.text ?? "AI context unavailable");
  const reason = text.includes(" — ") ? text.split(" — ").slice(1).join(" — ") : "";
  const small = { color: muted, fontSize: 12, fontFamily: "Inter_400Regular" } as const;
  if (sug?.changed && sug.suggested && assignment.levelLabel) {
    return (
      <View style={{ marginTop: 6, gap: 4 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Text style={[small, { textDecorationLine: "line-through" }]}>{assignment.levelLabel}</Text>
          <Text style={small}>→</Text>
          <LevelPill label={sug.suggested} />
        </View>
        <Text style={small}>(suggested){reason ? ` — ${reason}` : ""}</Text>
      </View>
    );
  }
  if (sug?.suggested && LEVELS.has(sug.suggested)) {
    const noChange = text.startsWith("No change");
    return (
      <View style={{ marginTop: 6, flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        {noChange && <Text style={small}>No change —</Text>}
        <LevelPill label={sug.suggested} />
        {reason ? <Text style={small}>{noChange ? reason : `— ${reason}`}</Text> : null}
      </View>
    );
  }
  return <Text style={[small, { marginTop: 6 }]}>{text}</Text>;
}

const cfStyles = StyleSheet.create({
  justFiledBanner: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 12, borderRadius: 12, marginBottom: 12 },
  justFiledBannerText: { fontSize: 13, fontFamily: "Inter_700Bold", color: "#fff", flex: 1 },
  filedBanner: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, marginBottom: 14 },
  filedBannerText: { fontSize: 12, fontFamily: "Inter_600SemiBold", flex: 1 },
  lockedLine: { fontSize: 12, fontFamily: "Inter_400Regular", marginBottom: 16 },
  sectionLabel: { fontSize: 13, lineHeight: 18, fontFamily: "Inter_600SemiBold", marginBottom: 8 },
  typeGrid: { gap: 8 },
  typeRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 14, borderRadius: 12, borderWidth: 1 },
  typeLabel: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  confirmedTypeRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 12, borderWidth: 1, marginBottom: 8 },
  addAnotherLink: { flexDirection: "row", alignItems: "center", gap: 6, paddingVertical: 6 },
  addAnotherLinkText: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
  // Underline treatment shared by every field in the form (name parts,
  // suffix/barangay pickers, notes) — transparent background, no border
  // except the 1px bottom rule. paddingVertical keeps the tap target large
  // even though the box itself is gone (one-handed, outdoor use).
  fieldGroup: { marginBottom: 14 },
  fieldLabel: { fontSize: 12, fontFamily: "Inter_500Medium", marginBottom: 6 },
  photoBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 12, borderRadius: 14, borderWidth: 1 },
  underlineInput: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 12, minHeight: 46, fontSize: 14, fontFamily: "Inter_500Medium" },
  formCard: { borderWidth: 1, borderRadius: 22, padding: 16, marginTop: 14 },
  underlinePicker: { flexDirection: "row", alignItems: "center", gap: 10 },
  underlinePickerText: { flex: 1, fontSize: 15, fontFamily: "Inter_400Regular" },
  sameAsBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20 },
  sameAsBadgeText: { fontSize: 10, fontFamily: "Inter_600SemiBold" },
  // Notes stays boxed (not underline, unlike the rest of the form) —
  // reverted per feedback: the underline treatment read worse here.
  notesInput: { borderWidth: 1, borderRadius: 16, padding: 14, fontSize: 15, fontFamily: "Inter_400Regular", minHeight: 90 },
  errorText: { fontSize: 13, fontFamily: "Inter_500Medium", marginTop: 12 },
  actionRow: { flexDirection: "row", gap: 10, marginTop: 16 },
  secondaryBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 15, borderRadius: 12, borderWidth: 1 },
  addAnotherBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 14, borderRadius: 18, borderWidth: 1, borderStyle: "dashed", marginTop: 22, marginBottom: 8 },
  secondaryBtnText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  primaryBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 15, borderRadius: 999 },
  primaryBtnText: { color: "#fff", fontSize: 14, fontFamily: "Inter_600SemiBold" },
  barangaySheet: { position: "absolute", bottom: 0, left: 0, right: 0, borderTopLeftRadius: 24, borderTopRightRadius: 24, borderWidth: 1, borderBottomWidth: 0, padding: 20, paddingBottom: 36, gap: 8 },
  barangayRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 16, borderRadius: 12, borderWidth: 1 },
  barangaySearch: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, borderWidth: 1, marginBottom: 4 },
  barangaySearchInput: { flex: 1, fontSize: 15, padding: 0 },
  // Capped so the sheet cannot grow past the screen on a long list, and so
  // the rows scroll under a search box that stays put.
  barangayList: { maxHeight: 360 },
  // The gap belongs here rather than as a margin on barangayRow: that row
  // style is shared with the Suffix sheet, whose rows are direct children of
  // a container that already gaps them, and would end up double-spaced.
  barangayListContent: { gap: 12, paddingBottom: 4 },
  barangayEmpty: { fontSize: 14, lineHeight: 20, paddingHorizontal: 4, paddingVertical: 18, textAlign: "center" },
  barangayRowText: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  reviewBlock: { marginTop: 12 },
  reviewLabel: { fontSize: 12, lineHeight: 16, fontFamily: "Inter_600SemiBold", marginBottom: 3 },
  reviewValue: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
});

const officersStyles = StyleSheet.create({
  overlay: { flex: 1, alignItems: "center", justifyContent: "center", padding: 20, backgroundColor: "rgba(0,0,0,0.6)" },
  sheet: { width: "100%", maxWidth: 320, borderRadius: 16, borderWidth: 1, padding: 16 },
  header: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 14 },
  iconWrap: { width: 32, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, fontSize: 15, fontFamily: "Inter_700Bold" },
  closeBtn: { width: 28, height: 28, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderWidth: 1 },
  avatar: { width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  name: { fontSize: 13, fontFamily: "Inter_600SemiBold" },
});

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: { flexDirection: "row", alignItems: "center", paddingHorizontal: 16, paddingBottom: 14, borderBottomWidth: 1, gap: 12 },
  backBtn: { padding: 4 },
  topBarTitle: { fontSize: 18, fontFamily: "Inter_600SemiBold", flex: 1 },
  statusPillTop: { borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4 },
  statusPillText: { fontSize: 12, fontFamily: "Inter_600SemiBold" },
  scroll: { padding: 16, gap: 12 },
  card: { borderRadius: 22, borderWidth: 1, padding: 16, gap: 14 },
  pageHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingBottom: 10, borderBottomWidth: 1 },
  eyebrow: { fontSize: 10.5, letterSpacing: 1, fontFamily: "Inter_700Bold", textTransform: "uppercase" },
  infoTile: { flexGrow: 1, flexBasis: "45%", borderWidth: 1, borderRadius: 16, padding: 10, gap: 4 },
  tabsBar: { flexDirection: "row", padding: 4, borderRadius: 999, borderWidth: 1 },
  tabBtn: { flex: 1, alignItems: "center", paddingVertical: 9, borderRadius: 999 },
  metaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  statusChip: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999 },
  rowIcon: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  initialsAvatar: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  cardLabel: { fontSize: 13, lineHeight: 18, fontFamily: "Inter_600SemiBold" },
  violationHeader: { flexDirection: "row", alignItems: "center", gap: 14 },
  iconCircle: { width: 56, height: 56, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  violationType: { fontSize: 20, fontFamily: "Inter_700Bold" },
  codeText: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  description: { fontSize: 15, fontFamily: "Inter_400Regular", lineHeight: 22 },
  infoRow: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingBottom: 12, borderBottomWidth: 1 },
  evidenceRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 4,
  },
  evidenceText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 19,
  },
  evidenceDivider: {
    borderTopWidth: 1,
    marginTop: 10,
    paddingTop: 10,
  },
  aiCard: { borderStyle: "dashed" },
  cardTitleRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  bigValue: { fontSize: 14, fontFamily: "Inter_600SemiBold", marginTop: 6, lineHeight: 22 },
  aiPill: { alignSelf: "flex-start", borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, marginTop: 6 },
  aiPillText: { fontSize: 12, fontFamily: "Inter_500Medium" },
  detailsToggle: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 8 },
  detailsText: { fontSize: 12, fontFamily: "Inter_500Medium" },
  closedBanner: { flexDirection: "row", gap: 10, borderRadius: 12, borderWidth: 1, padding: 14 },
  closedTitle: { fontSize: 16, fontFamily: "Inter_600SemiBold" },
  closedMeta: { fontSize: 12, fontFamily: "Inter_400Regular", marginTop: 2 },
  closedBody: { fontSize: 14, fontFamily: "Inter_400Regular", marginTop: 6, lineHeight: 20 },
  aiHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  aiNote: { fontSize: 11, fontFamily: "Inter_400Regular" },
  aiBadge: { fontSize: 14, fontFamily: "Inter_600SemiBold", marginTop: 6 },
  aiSuggestion: { fontSize: 15, fontFamily: "Inter_600SemiBold", marginTop: 6 },
  aiReason: {
    fontSize: 13,
    lineHeight: 18,
    fontStyle: "italic",
  },
  infoLabel: { fontSize: 12, lineHeight: 16, fontFamily: "Inter_400Regular" },
  infoValue: { fontSize: 14, fontFamily: "Inter_500Medium", marginTop: 2 },
  actionBar: { flexDirection: "row", padding: 16, gap: 12, borderTopWidth: 1 },
  dismissBtn: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 20, paddingVertical: 14, borderRadius: 999, borderWidth: 1 },
  dismissBtnText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  reassignBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 13, borderRadius: 999, borderWidth: 1 },
  reassignBtnText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  advanceBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 14, borderRadius: 999 },
  advanceBtnText: { color: "#fff", fontSize: 15, fontFamily: "Inter_600SemiBold" },
  notFound: { marginTop: 12, fontSize: 16, fontFamily: "Inter_400Regular" },
  modalBackdrop: { flex: 1, justifyContent: "flex-end" },
  modalOverlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.55)" },
  modalSheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, borderWidth: 1, borderBottomWidth: 0, padding: 20, paddingBottom: 36, gap: 14 },
  modalHandle: { width: 40, height: 4, borderRadius: 2, alignSelf: "center", marginBottom: 4 },
  modalHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
  modalIconWrap: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  modalTitle: { fontSize: 17, fontFamily: "Inter_700Bold" },
  modalSubtitle: { fontSize: 13, fontFamily: "Inter_400Regular", marginTop: 2 },
  modalSectionLabel: { fontSize: 13, lineHeight: 18, fontFamily: "Inter_600SemiBold" },
  reasonGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  reasonChip: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, borderWidth: 1 },
  reasonText: { fontSize: 13, fontFamily: "Inter_500Medium" },
  modalInput: { borderWidth: 1, borderRadius: 12, padding: 12, fontSize: 14, fontFamily: "Inter_400Regular", minHeight: 80, textAlignVertical: "top" },
  modalActions: { flexDirection: "row", gap: 10, marginTop: 4 },
  modalCancelBtn: { paddingHorizontal: 20, paddingVertical: 14, borderRadius: 12, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  modalCancelText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
  modalConfirmBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 14, borderRadius: 12, borderWidth: 1 },
  modalConfirmText: { fontSize: 15, fontFamily: "Inter_600SemiBold" },
});
