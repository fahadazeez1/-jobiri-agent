import type { Interview, Question } from '../src/types.ts';

export const question = (id: string, changes: Partial<Question> = {}): Question => ({
  id, text: `Question ${id}?`, skillId: 'technical', expected: `Expected ${id}`, followUp: 'none', followUpText: '', answerSeconds: 60, ...changes,
});

export const interview = (questions: Question[], durationMinutes = 15): Interview => ({
  interviewId: 'i1', candidateName: 'Priya Shah', jobTitle: 'Java Developer', company: 'Acme',
  setup: {
    scripts: {
      video: {
        language: 'English', voice: 'asha', speed: 'normal', durationMinutes, questions,
        greeting: 'Hello {name}, welcome to {company} for the {job} role.', closing: 'Goodbye {name}.',
        silenceSeconds: 8, silenceReply: 'Shall I repeat?', timeUpReply: 'Next question.', candidateQuestionReply: 'I will pass it on.',
      },
    },
    skills: [{ id: 'technical', name: 'Technical', description: 'Correct' }, { id: 'communication', name: 'Communication', description: 'Clear' }],
    neverAsk: 'age', instructions: 'Salary is discussed later.', integrityChecks: [],
  },
});
