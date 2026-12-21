import { useEffect, useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import { Extension, Node } from '@tiptap/core';
import { Plugin, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import * as C from '@worldstack/core';
import * as Y from 'yjs';
import { Icon } from './icon.js';
import type { Context } from './workspace.js';

export function Body({ ctx, doc, entry }: { ctx: Context; doc: Y.Doc; entry: C.IndexEntry }) {
  return <RichBody ctx={ctx} fragment={C.entityBody(doc)} label={entry.typeId === C.SESSION_TYPE ? 'Recap' : 'public'} writable={()=>ctx.can(entry.id)} id={entry.id}/>;
}

export function RichBody({ctx,fragment,writable,label,onEditor,id}:{
  ctx:Context;fragment:Y.XmlFragment;writable:()=>boolean;label:string;
  onEditor?:(e:import('@tiptap/core').Editor|null)=>void;id?:string;
}) {
  const write = useRef(writable);
  write.current = writable;
  const resolve = C.resolver(ctx.view.index);
  const day = ctx.now?.day;
  const restricted = !C.manager(ctx.audience);
  const concealed = (range: unknown) =>
    C.isRange(range) && (day === undefined ? restricted : !C.inRange(range, day, resolve));
  const hidden = fragment.toArray().some((b) => b instanceof Y.XmlElement && concealed(C.blockRange(b)));
  const editable = write.current() && !hidden;
  const live = useRef(ctx);
  live.current = ctx;
  const editor = useEditor(
    {
      editable,
      extensions: [
        StarterKit.configure({ undoRedo: false, link: false, underline: false, trailingNode: false }),
        Node.create({
          name: 'mention',
          inline: true,
          group: 'inline',
          atom: true,
          addAttributes() {
            return { entityId: { default: null, rendered: false } };
          },
          renderHTML({ node }) {
            const target = live.current.entries.find((e) => e.id === node.attrs.entityId);
            return target ? ['span', { class: 'mention' }, target.name] : ['span', { class: 'hidden' }, ''];
          },
          addNodeView() {
            return ({ node }) => {
              const dom = document.createElement('button');
              dom.className = 'mention';
              dom.type = 'button';
              const target = live.current.entries.find((e) => e.id === node.attrs.entityId);
              dom.hidden = !target;
              dom.textContent = target?.name ?? '';
              dom.onclick = (ev) => {
                if (target) live.current.visit(target.id, ev.shiftKey);
              };
              return { dom, stopEvent: () => true };
            };
          },
        }),
        Extension.create({
          name: 'datedBlocks',
          addGlobalAttributes() {
            return [
              {
                types: [
                  'paragraph',
                  'heading',
                  'blockquote',
                  'bulletList',
                  'orderedList',
                  'codeBlock',
                  'horizontalRule',
                ],
                attributes: { when: { default: null, rendered: false, parseHTML: () => null } },
              },
            ];
          },
          addProseMirrorPlugins() {
            return [
              new Plugin({
                filterTransaction: (tr) =>
                  !tr.docChanged || !!tr.getMeta('y-sync$') || (write.current() && editable),
                props: {
                  // An entity dragged in from anywhere in the app becomes a mention where it lands.
                  handleDrop(view, event) {
                    const id = (event.dataTransfer?.getData('application/worldstack') ?? '').replace(/^run:/, '');
                    if (!id) return false;
                    event.preventDefault();
                    const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
                    const type = view.state.schema.nodes.mention;
                    if (!at || !type || !write.current() || !editable || !live.current.entries.some((e) => e.id === id)) return true;
                    // Snap to the nearest text position so a drop between blocks joins a paragraph instead of making one.
                    const tr = view.state.tr;
                    tr.setSelection(TextSelection.near(tr.doc.resolve(at.pos), -1));
                    view.dispatch(tr.replaceSelectionWith(type.create({ entityId: id }), false));
                    view.focus();
                    return true;
                  },
                  decorations(state) {
                    const decorations: Decoration[] = [];
                    state.doc.forEach((node, pos) => {
                      if (concealed(node.attrs.when))
                        decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: 'hidden' }));
                    });
                    return DecorationSet.create(state.doc, decorations);
                  },
                },
              }),
            ];
          },
        }),
        Collaboration.configure({ fragment }),
      ],
    },
    [fragment, day, editable, restricted, JSON.stringify(ctx.entries.map((e) => [e.id, e.name]))],
  );
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.updateState(editor.state);
  }, [ctx.revision, editor]);
  useEffect(()=>{onEditor?.(editor);return ()=>onEditor?.(null);},[editor,onEditor]);
  if (!editor) return null;
  function date(end: boolean) {
    const b = fragment.get(editor!.state.selection.$from.index(0));
    if (b instanceof Y.XmlElement && ctx.now && write.current())
      C.setBlockRange(b, { ...C.blockRange(b), [end ? 'to' : 'from']: ctx.now });
  }
  return (
    <div className="body" data-body={label} aria-label={label}>
      {hidden && <p>Some passages are hidden at this date. Change date to edit the full text.</p>}
      {editable && (
        <div className="tools">
          <select
            aria-label={label==='public'?'Mention entity':'Mention entity in '+label}
            value=""
            onChange={(e) =>
              editor
                .chain()
                .focus()
                .insertContent({ type: 'mention', attrs: { entityId: e.target.value } })
                .run()
            }
          >
            <option disabled value="">
              Mention…
            </option>
            {ctx.entries
              .filter((t) => t.id !== id)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
          <button title="Bold" aria-label="Bold" onClick={() => editor.chain().focus().toggleBold().run()}>
            <Icon name="bold" />
          </button>
          <button
            title="Italic"
            aria-label="Italic"
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            <Icon name="italic" />
          </button>
          <button
            title="Heading"
            aria-label="Heading"
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            <Icon name="heading" />
          </button>
          <button
            title="List"
            aria-label="List"
            onClick={() => editor.chain().focus().toggleBulletList().run()}
          >
            <Icon name="list" />
          </button>
          <button
            title="Quote"
            aria-label="Quote"
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
          >
            <Icon name="quote" />
          </button>
          {ctx.now && (
            <span className="block-tools">
              <button onClick={() => date(false)}>Start block</button>
              <button onClick={() => date(true)}>End block</button>
            </span>
          )}
        </div>
      )}
      <EditorContent editor={editor} />
    </div>
  );
}
