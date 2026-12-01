using System;
namespace A.B;
/// <summary>Weird <see cref="Foo"/> type.</summary>
[Serializable]
public partial class Weird<T> : Base<T>, IThing where T : class
{
    private const string Path = "a{b};c";
    [SerializeField, Tooltip("Speed in m/s")] private float _speed = 3.5f;
    public int Count { get; private set; } = 5;
    public string Name => $"x{(Count > 1 ? "}" : "{")}y";
    public event Action<int> Changed;
    public Weird(int a) : base(a) { var s = new { X = 1 }; }
    public static Weird<T> operator +(Weird<T> a, Weird<T> b) => a;
    public T this[int i] { get { return default; } }
    /// <summary>Generic method.</summary>
    public IDisposable Subscribe<TEvent>(Action<TEvent> handler) where TEvent : struct { if (x) { } return null; }
    private void Update() { char c = '{'; }
    public enum Mode { Idle = 0, [Obsolete] Run, Flee = 1 << 2 }
    public record Point(int X, int Y);
    private readonly Func<int, int> _f = x => { return x; };
}
public interface IThing { void Do(int x); int Value { get; } }
public delegate void Handler<T>(T value);
