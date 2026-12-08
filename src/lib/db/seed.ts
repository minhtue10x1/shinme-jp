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
