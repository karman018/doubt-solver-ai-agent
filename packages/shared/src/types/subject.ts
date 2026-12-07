export type SubjectName = 'Physics' | 'Chemistry' | 'Mathematics' | 'Biology';

export interface Subject {
  id: string;
  schoolId: string;
  name: SubjectName;
  classLevel: 11 | 12;
  isActive: boolean;
}

export interface Chapter {
  id: string;
  subjectId: string;
  name: string;
  chapterNumber: number;
  syllabusYear: number;
}
