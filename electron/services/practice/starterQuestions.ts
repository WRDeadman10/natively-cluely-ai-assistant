/**
 * Starter questions for a practice interview, by role: original, and asked the
 * way an interviewer says them aloud. They need no answer bank, brief or model.
 *
 * Pure data. No platform branches.
 */

export type PracticeRole = 'unity' | 'software' | 'frontend' | 'backend' | 'data' | 'behavioural';

export const STARTER_QUESTIONS: Readonly<Record<PracticeRole, { label: string; questions: readonly string[] }>> = {
    unity: {
        label: 'Unity / game developer',
        questions: [
            'Can you walk me through a game or feature you built in Unity, and which parts were yours?',
            'A scene runs well on your PC but drops frames on a mid-range phone. How would you find the cause?',
            'How do you keep garbage collection from causing stutter during gameplay?',
            'When would you use ScriptableObjects, and when would you avoid them?',
            'What is the difference between Update, FixedUpdate and LateUpdate, and what do you put in each?',
            'How would you build an object pool, and when is one not worth having?',
            'How do you structure a Unity project so that several people can work on it without breaking each other?',
            'How would you load a large level without a long freeze?',
            'A physics object sometimes passes straight through a wall. What do you check?',
            'How would you design a save system that still opens old saves after an update?',
            'What are your options for reducing draw calls, and how do you choose between them?',
            'How do you decide whether something belongs in a coroutine, an async method or a job?',
        ],
    },
    software: {
        label: 'Software developer',
        questions: [
            'Can you describe a system you worked on, and one decision in it you would make differently today?',
            'How do you find a bug that only shows up in production?',
            'How would you design a service that shortens links?',
            'What makes code easy to change a year after it was written?',
            'How do you decide what to test, and what not to test?',
            'When would you choose a hash map over a sorted structure?',
            'Two threads update the same value and it is sometimes wrong. What is happening, and how do you fix it?',
            'What do you look for when you review someone else\'s code?',
            'How would you break a large, risky change into safe steps?',
            'How do you handle an external service that is slow or fails now and then?',
            'What does it mean for an operation to be idempotent, and where have you needed it?',
        ],
    },
    frontend: {
        label: 'Frontend developer',
        questions: [
            'Can you walk me through a user interface you built that you are proud of?',
            'A page feels slow to respond when people type. How would you find out why?',
            'How do you decide where state should live in a component tree?',
            'What happens between typing an address in the browser and seeing the page?',
            'How do you make a custom dropdown work for keyboard and screen reader users?',
            'How would you show a list of ten thousand rows without the page slowing down?',
            'What causes a layout to jump while a page loads, and how do you prevent it?',
            'How do you handle a form that fails to save so that nobody loses their input?',
            'How would you protect a web app against cross-site scripting?',
            'Two requests are sent and the older one answers last. How do you stop it from overwriting the newer data?',
        ],
    },
    backend: {
        label: 'Backend developer',
        questions: [
            'Can you describe an API you designed, and how it changed over time?',
            'A database query that used to be fast is now slow. How do you investigate?',
            'How would you design a rate limiter for a public API?',
            'When would you put a queue between two services, and what new problems does it bring?',
            'How do you change a database table that is in constant use without downtime?',
            'What would you cache, and how do you know when the cached value is wrong?',
            'How do you make sure a payment is not taken twice when a request is retried?',
            'What do transaction isolation levels protect you from?',
            'How do you store passwords and other secrets?',
            'What would you measure and alert on for a new service on its first day?',
        ],
    },
    data: {
        label: 'Data analyst / data scientist',
        questions: [
            'Can you tell me about an analysis of yours that changed a decision?',
            'Two reports show different numbers for the same metric. How do you find out which one is right?',
            'How do you deal with missing values, and what can go wrong when you fill them in?',
            'How would you explain a p-value to someone who has never studied statistics?',
            'How would you set up a test to find out whether a new checkout page sells more?',
            'What is the difference between an inner join and a left join, and when does it matter?',
            'A model does very well in testing and badly in real use. What could be the reasons?',
            'When is accuracy a poor way to judge a model, and what would you use instead?',
            'How do you build a data pipeline that you can safely run twice?',
            'Sales dropped ten percent last week. How would you look into it?',
        ],
    },
    behavioural: {
        label: 'Behavioural questions',
        questions: [
            'Can you tell me a bit about yourself and what brought you here?',
            'Can you tell me about a time you disagreed with a colleague, and how it ended?',
            'What is a mistake you made at work, and what did you change because of it?',
            'Can you describe a time you had to deliver with less time than you needed?',
            'How do you react when you get feedback you do not agree with?',
            'Can you tell me about something difficult you had to learn quickly?',
            'What do you do when priorities change in the middle of your work?',
            'Can you give me an example of helping someone else on your team succeed?',
            'Why are you interested in this role?',
            'Where would you like your work to take you in the next few years?',
        ],
    },
};

export const PRACTICE_ROLES = Object.keys(STARTER_QUESTIONS) as PracticeRole[];

export function isPracticeRole(value: unknown): value is PracticeRole {
    return typeof value === 'string' && (PRACTICE_ROLES as string[]).includes(value);
}

/** `count` of them in a random order. */
export function pickRandom<T>(from: readonly T[], count: number, random: () => number = Math.random): T[] {
    const rest = [...from];
    const out: T[] = [];
    while (rest.length && out.length < count) out.push(...rest.splice(Math.floor(random() * rest.length), 1));
    return out;
}
