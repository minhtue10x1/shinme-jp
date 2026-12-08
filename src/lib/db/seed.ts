import { collection, deleteDoc, doc, getDocs, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  getClasses,
  deleteClass,
  saveClass,
  saveTestDoc,
  saveAnnouncementDoc,
} from "@/lib/db/services";
import { MOCK_CLASSES, INITIAL_ANNOUNCEMENTS } from "@/lib/classroom-store";
import { INITIAL_TESTS } from "@/lib/test-center-store";
import type { ClassDoc, JLPTTestDoc, AnnouncementDoc } from "@/lib/db/schema";

const LEGACY_N3_ID = "cls-n3-246";
const NEW_N3_ID = "cls-n3-01";
const NEW_N3_NAME = "Lớp JLPT N3 — Trung cấp (N3-01)";
const NEW_N3_SHORT = "N3-01";

/**
 * One-time silent migration for Admin: relinks all existing Firestore documents
 * (tests, assignments, materials, announcements, users) that pointed to the
 * legacy N3 class (`cls-n3-246`) over to the current N3 class (`cls-n3-01`).
 */
export async function migrateLegacyN3ClassData(): Promise<number> {
  let updatedCount = 0;

  const collectionsToMigrate: Array<{ name: string; classNameValue: string }> = [
    { name: "tests", classNameValue: NEW_N3_NAME },
    { name: "assignments", classNameValue: NEW_N3_SHORT },
    { name: "materials", classNameValue: NEW_N3_SHORT },
    { name: "announcements", classNameValue: NEW_N3_NAME },
  ];

  for (const col of collectionsToMigrate) {
    try {
      const snap = await getDocs(collection(db, col.name));
      for (const d of snap.docs) {
        const data = d.data() as { classId?: string; className?: string };
        if (
          data.classId === LEGACY_N3_ID ||
          (data.className && data.className.includes("N3-Tối 246"))
        ) {
          await updateDoc(doc(db, col.name, d.id), {
            classId: NEW_N3_ID,
            className: col.classNameValue,
          });
          updatedCount++;
        }
      }
    } catch (err) {
      console.warn(`[migrateLegacyN3] Skipped ${col.name}:`, err);
    }
  }

  // Also migrate users (`classId`, `className`, `taughtClassIds`) & remove duplicate legacy seed docs
  try {
    const usersSnap = await getDocs(collection(db, "users"));
    const realAuthEmails = new Set<string>();
    for (const d of usersSnap.docs) {
      const data = d.data() as { email?: string };
      const emailKey = (data.email || "").trim().toLowerCase();
      if (emailKey && !/^(admin|std|ss|mock)-/i.test(d.id) && d.id.length >= 20) {
        realAuthEmails.add(emailKey);
      }
    }

    for (const d of usersSnap.docs) {
      const data = d.data() as {
        email?: string;
        classId?: string;
        className?: string;
        taughtClassIds?: string[];
      };
      const emailKey = (data.email || "").trim().toLowerCase();
      const isLegacyDoc = /^(admin|std|ss|mock)-/i.test(d.id) || d.id.length < 20;
      if (isLegacyDoc && emailKey && realAuthEmails.has(emailKey)) {
        await deleteDoc(doc(db, "users", d.id));
        updatedCount++;
        continue;
      }

      const patch: Record<string, unknown> = {};
      if (data.classId === LEGACY_N3_ID || data.className?.includes("N3-Tối 246")) {
        patch.classId = NEW_N3_ID;
        patch.className = NEW_N3_NAME;
      }
      if (Array.isArray(data.taughtClassIds) && data.taughtClassIds.includes(LEGACY_N3_ID)) {
        patch.taughtClassIds = Array.from(
          new Set(data.taughtClassIds.map((id) => (id === LEGACY_N3_ID ? NEW_N3_ID : id)))
        );
      }
      if (Object.keys(patch).length > 0) {
        await updateDoc(doc(db, "users", d.id), patch);
        updatedCount++;
      }
    }
  } catch (err) {
    console.warn("[migrateLegacyN3] Skipped users:", err);
  }

  return updatedCount;
}

/**
 * Resets the `classes` collection in Firestore to exactly 4 clean classes:
 * 1 class per level (N5-01, N4-01, N3-01, N2-01).
 */
export async function resetClassesToN5N2(): Promise<ClassDoc[]> {
  const existing = await getClasses();
  const targetIds = new Set(MOCK_CLASSES.map((c) => c.id));

  // Remove old/extra classes not in the 4 clean N5-N2 defaults
  await Promise.all(
    existing
      .filter((c) => !targetIds.has(c.id))
      .map((c) => deleteClass(c.id).catch(() => undefined))
  );

  const created: ClassDoc[] = [];
  for (const c of MOCK_CLASSES) {
    const classDoc: ClassDoc = {
      id: c.id,
      code: c.shortName,
      name: c.name,
      shortName: c.shortName,
      level: c.level,
      senseiId: c.senseiId,
      senseiName: c.sensei,
      schedule: c.schedule,
      time: c.time,
      room: c.room,
      totalSessions: c.totalSessions,
      completedSessions: c.completedSessions,
      studentsCount: c.studentsCount,
      currentLesson: c.currentLesson,
      currentLessonJa: c.currentLessonJa,
      createdAt: new Date().toISOString(),
    };
    await saveClass(classDoc);
    created.push(classDoc);
  }
  return created;
}

/**
 * Seed all initial realistic Shinme data to Cloud Firestore
 */
export async function seedFirestoreInitialData(): Promise<{
  classesCount: number;
  testsCount: number;
  announcementsCount: number;
}> {
  // 1. Seed Classes
  let classesCount = 0;
  for (const c of MOCK_CLASSES) {
    const classDoc: ClassDoc = {
      id: c.id,
      code: c.shortName,
      name: c.name,
      shortName: c.shortName,
      level: c.level,
      senseiId: c.senseiId,
      senseiName: c.sensei,
      schedule: c.schedule,
      time: c.time,
      room: c.room,
      totalSessions: c.totalSessions,
      completedSessions: c.completedSessions,
      studentsCount: c.studentsCount,
      currentLesson: c.currentLesson,
      currentLessonJa: c.currentLessonJa,
      createdAt: new Date().toISOString(),
    };
    await saveClass(classDoc);
    classesCount++;
  }

  // 2. Seed Tests
  let testsCount = 0;
  for (const t of INITIAL_TESTS) {
    const testDoc: JLPTTestDoc = {
      id: t.id,
      code: t.code,
      title: t.title,
      titleJa: t.titleJa,
      classId: t.classId,
      className: t.className,
      level: t.level,
      durationMinutes: t.durationMinutes,
      deadline: t.deadline,
      maxAttempts: t.maxAttempts,
      passScore: t.passScore,
      totalPoints: t.totalPoints,
      shuffleQuestions: t.shuffleQuestions,
      createdBy: t.createdBy,
      createdAt: t.createdAt,
      questions: t.questions,
    };
    await saveTestDoc(testDoc);
    testsCount++;
  }

  // 3. Seed Announcements
  let announcementsCount = 0;
  for (const a of INITIAL_ANNOUNCEMENTS) {
    const annDoc: AnnouncementDoc = {
      id: a.id,
      classId: a.classId,
      className: a.className,
      title: a.title,
      titleJa: a.titleJa,
      content: a.content,
      authorName: a.authorName,
      authorRole: a.authorRole,
      category: a.category,
      isPinned: a.isPinned,
      createdAt: a.createdAt,
    };
    await saveAnnouncementDoc(annDoc);
    announcementsCount++;
  }

  return { classesCount, testsCount, announcementsCount };
}
