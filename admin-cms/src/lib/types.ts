// Shared Firebase data model used by web and mobile.

/** webmaster = technical super-administrator (SRS 3.4): system health, devices, audit, settings; no academic data. */
export type UserRole = 'faculty' | 'admin' | 'webmaster' | 'mount' | 'student';

export interface AppUser {
  uid: string;
  email: string;
  displayName: string;
  phone?: string;
  gender?: string;
  role: UserRole;
  active: boolean;
  approvalStatus?: 'pending' | 'approved' | 'rejected';
  facultyId: string;
  /** Role Master role from User Manager. */
  roleId?: string;
  subject: string;
  /** Mount devices: the classroom this tripod is locked to. */
  classroomId: string;
  classroomName: string;
  degreeId?: string;
  streamId?: string;
  year?: number;
  batchId?: string;
  batchName?: string;
  createdAt: string;
}

export type RecordingStatus =
  | 'ready'
  | 'recording'
  | 'saved_locally'
  | 'uploading'
  | 'uploaded'
  | 'published'
  | 'archived'
  | 'failed';

export interface Recording {
  id: string;
  courseId: string;
  courseName: string;
  batchId: string;
  batchName: string;
  lectureNumber: string;
  sessionId: string;
  facultyUid: string;
  mountUid: string;
  classroomId: string;
  classroomName: string;
  facultyId: string;
  facultyName: string;
  degreeId?: string;
  className: string;
  degreeName: string;
  streamId?: string;
  streamName: string;
  year: number;
  subjectId: string;
  subjectName: string;
  chapter: string;
  topic: string;
  recordedAt: string;
  durationSeconds: number;
  fileSizeBytes: number;
  mimeType?: string;
  storagePath: string;
  videoApiId?: string;
  partFileIds?: string[];
  thumbnailPath: string;
  status: RecordingStatus;
  publicationStatus: 'published' | 'unpublished';
  uploadProgress: number;
  errorMessage: string;
  notes: string;
  startedAt: string;
  endedAt: string;
  uploadedAt: string;
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
  /** SRS 4.7 lifecycle events with their times, oldest first. */
  statusHistory: StatusEvent[];
}

export interface StatusEvent { event: string; at: string; detail?: string }

export interface Classroom {
  id: string;
  roomNo: string;
  capacity: number;
  active: boolean;
}

export interface Batch {
  id: string;
  degreeId: string;
  streamId: string;
  year: number;
  name: string;
  classroomId: string;
  classroomName: string;
  active: boolean;
}

/** e.g. B.Tech, 4 years. Years 1..durationYears are generated from it. */
export interface Degree {
  id: string;
  name: string;
  durationYears: number;
  active: boolean;
}

/** e.g. Computer Science & Engineering (CSE). Unique within its degree. */
export interface Stream {
  id: string;
  degreeId: string;
  name: string;
  code: string;
  active: boolean;
}

export interface Subject {
  id: string;
  name: string;
  code: string;
  degreeId: string;
  streamId: string;
  /** 1-based year of study. */
  year: number;
  /** Faculty assigned to teach this subject. */
  facultyUids: string[];
  chapters: string[];
  active: boolean;
  /** Pre-university-structure subjects only. */
  legacyClassName: string;
}

/** subjects/{subjectId}/chapters/{id}, added by the assigned faculty. */
export interface Chapter {
  id: string;
  subjectId: string;
  name: string;
  topics: string[];
  createdByName: string;
}

export interface MountDevice {
  mountUid: string;
  deviceName: string;
  facultyUid: string;
  facultyName: string;
  pairedAt: string;
  state: string;
  lastSeen: number;
  freeBytes: number;
  sessionTopic: string;
}

/** devices/{mountUid}: health reported by each classroom phone (SRS 4.4 / 6.3). */
export interface DeviceHealth {
  mountUid: string;
  deviceName: string;
  accountEmail: string;
  platform: string;
  osVersion: string;
  appVersion: string;
  classroomId: string;
  classroomName: string;
  state: string;
  sessionId: string;
  controlledBy: string;
  freeBytes: number;
  storageStatus: 'ok' | 'low' | 'critical';
  micPermission: 'granted' | 'denied' | 'undetermined' | 'unknown';
  /** FR-DEV-008: USB collar mic plugged in ('unsupported' = app build too old to check). */
  usbMic: 'connected' | 'missing' | 'unsupported';
  usbMicName: string;
  pendingUploads: number;
  failedUploads: number;
  lastError: string;
  lastErrorAt: string;
  bootedAt: string;
  lastHeartbeat: number;
  /** When an admin last pressed Wake for this phone (ms), 0 if never. */
  wakeRequestedAt: number;
  /** The wakeRequestedAt value the phone last answered (echoed, so clocks do not matter). */
  wakeAckFor: number;
  /** Set once an offline alert was raised for this phone; cleared when it reports again. */
  offlineNotifiedAt: string;
}

/** SRS FR-DEV-007 device states, derived from the latest heartbeat. */
export type DeviceCondition = 'Offline' | 'Recording' | 'Uploading' | 'Microphone Error' | 'Storage Warning' | 'Fault' | 'Online';
