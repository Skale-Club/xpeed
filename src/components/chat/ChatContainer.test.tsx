import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '@/lib/i18n';

const h = vi.hoisted(() => ({ messages: vi.fn(), reply: vi.fn(), save: vi.fn(), conversations:vi.fn(), report: vi.fn() }));
const conversation = (id: string) => ({ id, title: id, car_profile_id: `car-${id}`, updated_at: '2026-10-28T00:00:00Z' });
vi.mock('@/contexts/CarsContext', () => ({ useCarsContext: () => ({ selectedCar: { id: 'car-current', name: 'Current car' } }) }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/ai-client', () => ({ chatViaEdge: h.reply, AiError: class extends Error {} }));
vi.mock('@/lib/chat/db', () => ({
  getConversations: h.conversations,
  getMessages: h.messages, saveMessage: h.save, updateConversationTitle: async () => {},
  createConversation: async () => conversation('New'), deleteConversation: async () => {},
  buildChatContext: async (id: string) => ({ vehicle: { name: id }, sessionCount: 0 }),
}));
vi.mock('@/lib/play-policy-client', () => ({ playPolicyRequest: h.report }));
import { ChatContainer } from './ChatContainer';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const message = (text: string) => ({ id: text, role: 'assistant', parts: [{ type: 'text', text }], createdAt: '' });
async function openConversation(id: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Show past conversations' }));
  const history = await screen.findByRole('region', { name: 'Past conversations' });
  fireEvent.click(await within(history).findByRole('button', { name: new RegExp(`^${id}`) }));
}
function sendQuestion() {
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'My question' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}
beforeEach(async () => {
  vi.clearAllMocks();
  h.conversations.mockResolvedValue([conversation('A'),conversation('B')]);
  await i18n.changeLanguage('en');
  h.messages.mockImplementation(async (id: string) => [message(`History ${id}`)]);
  h.save.mockImplementation(async (_conversation: string, role: 'user' | 'assistant') => ({
    id: role === 'assistant' ? '11111111-1111-4111-8111-111111111111' : 'saved-question',
  }));
  h.report.mockResolvedValue({ reported: true });
  h.reply.mockResolvedValue('Answer');
});
afterEach(cleanup);

it('waits for conversation history before accepting a new question',async()=>{
 const pending=deferred<ReturnType<typeof message>[]>();h.messages.mockReturnValueOnce(pending.promise);
 render(<ChatContainer isOpen onClose={()=>{}}/>);await openConversation('A');
 expect(screen.getByRole('textbox',{name:'Message'})).toBeDisabled();
 expect(h.reply).not.toHaveBeenCalled();
 await act(async()=>pending.resolve([message('History A')]));
 expect(await screen.findByText('History A')).toBeInTheDocument();
 expect(screen.getByRole('textbox',{name:'Message'})).not.toBeDisabled();
 await openConversation('A');expect(h.messages).toHaveBeenCalledTimes(1);
 expect(screen.getByText('History A')).toBeInTheDocument();
});

it('retries failed conversation history without replacing it with an empty chat',async()=>{
 h.messages.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([message('Recovered history')]);
 render(<ChatContainer isOpen onClose={()=>{}}/>);await openConversation('A');
 expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this conversation");
 expect(screen.getByRole('textbox',{name:'Message'})).toBeDisabled();
 fireEvent.click(screen.getByRole('button',{name:'Try again'}));
 expect(await screen.findByText('Recovered history')).toBeInTheDocument();
});

it('reports and retries an unavailable list of past conversations',async()=>{
 h.conversations.mockRejectedValueOnce(new Error('offline'));
 render(<ChatContainer isOpen onClose={()=>{}}/>);
 expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your past conversations");
 fireEvent.click(screen.getByRole('button',{name:'Try again'}));
 await waitFor(()=>expect(h.conversations).toHaveBeenCalledTimes(2));
 await waitFor(()=>expect(screen.queryByRole('alert')).not.toBeInTheDocument());
});

it('saves a delayed answer in its original conversation without showing it in another one', async () => {
  const reply = deferred<string>();
  h.reply.mockReturnValue(reply.promise);
  render(<ChatContainer isOpen onClose={() => {}} />);
  await openConversation('A');
  await screen.findByText('History A');
  sendQuestion();
  await waitFor(() => expect(h.reply).toHaveBeenCalled());
  expect(h.conversations).toHaveBeenCalledWith();
  expect(h.reply).toHaveBeenCalledWith([{ role: 'model', parts: 'History A' }], 'My question', {}, 'car-A');
  await openConversation('B');
  await screen.findByText('History B');
  await act(async () => { reply.resolve('Answer for A'); });
  await waitFor(() => expect(h.save).toHaveBeenCalledWith('A', 'assistant', [{ type: 'text', text: 'Answer for A' }]));
  expect(screen.queryByText('Answer for A')).not.toBeInTheDocument();
  expect(screen.getByText('History B')).toBeInTheDocument();
});

it('ignores history that arrives after a different conversation is selected', async () => {
  const slow = deferred<ReturnType<typeof message>[]>();
  h.messages.mockImplementation((id: string) => id === 'A' ? slow.promise : Promise.resolve([message('History B')]));
  render(<ChatContainer isOpen onClose={() => {}} />);
  await openConversation('A');
  await waitFor(() => expect(h.messages).toHaveBeenCalledWith('A'));
  await openConversation('B');
  await screen.findByText('History B');
  await act(async () => { slow.resolve([message('Late history A')]); });
  expect(screen.queryByText('Late history A')).not.toBeInTheDocument();
  expect(screen.getByText('History B')).toBeInTheDocument();
});

it('opens history inside the same dialog and preserves the draft when returning to chat', async () => {
  render(<ChatContainer isOpen onClose={() => {}} />);
  const input = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(input, { target: { value: 'My draft question' } });
  expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
  expect(screen.getByRole('dialog').querySelector('img')).toHaveAttribute('src', '/logo.svg');
  fireEvent.click(screen.getByRole('button', { name: 'Show past conversations' }));
  expect(await screen.findByRole('region', { name: 'Past conversations' })).toBeVisible();
  expect(screen.getAllByRole('dialog')).toHaveLength(1);
  expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('My draft question');
});

it('starts a blank conversation from a labelled action in history and uses the app logo for replies', async () => {
  render(<ChatContainer isOpen onClose={() => {}} />);
  await openConversation('A');
  await screen.findByText('History A');
  expect(screen.getByRole('img', { name: 'Xpeed' })).toHaveAttribute('src', '/logo.svg');
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'Old draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Show past conversations' }));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
  expect(screen.queryByText('History A')).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Past conversations' })).not.toBeInTheDocument();
  sendQuestion();
  await waitFor(() => expect(h.save).toHaveBeenCalledWith('New', 'user', [{ type: 'text', text: 'My question' }]));
  await screen.findByText('Answer');
});

it('reports a new assistant reply with its stored ID and a fixed reason', async () => {
  render(<ChatContainer isOpen onClose={() => {}} />);
  sendQuestion();
  await screen.findByText('Answer');
  fireEvent.click(screen.getByRole('button', { name: 'Report answer' }));
  expect(screen.getByRole('button', { name: 'Send report' })).toBeDisabled();
  fireEvent.change(screen.getByRole('combobox', { name: 'Reason' }), { target: { value: 'harassment' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
  expect(await screen.findByText('Report sent. Thank you.')).toBeInTheDocument();
  expect(h.report).toHaveBeenCalledWith('content-reports', {
    authenticated: true, method: 'POST',
    body: { kind: 'assistant', target: '11111111-1111-4111-8111-111111111111', reason: 'harassment' },
  });
});
