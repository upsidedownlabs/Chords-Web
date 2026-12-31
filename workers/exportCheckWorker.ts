// Runs the Filter Generator's float32 export check (exportProblem) off the main
// thread: it simulates the generated code and can take up to a second or so,
// which would otherwise freeze typing. Each request carries an id; the page
// ignores answers for settings it has since changed.
import { exportProblem, type Section } from '../src/lib/butterworth';

type Request = { id: number; sos: Section[]; rate: number };

self.onmessage = ({ data }: MessageEvent<Request>) => {
    const { id, sos, rate } = data;
    let problem: string | null;
    try {
        problem = exportProblem(sos, rate);
    } catch {
        problem = "The export couldn't be checked. Try other settings.";
    }
    self.postMessage({ id, problem });
};
