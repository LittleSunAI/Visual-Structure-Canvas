using System;
using System.IO;
using System.Text;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
class CleanupSafeFile {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string p,uint access,uint share,IntPtr sec,uint creation,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandle(SafeFileHandle h,StringBuilder p,uint count,uint flags);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle h,int kind,IntPtr data,uint size);
 [DllImport("advapi32.dll",SetLastError=true)] static extern uint GetSecurityInfo(SafeFileHandle h,uint kind,uint requested,out IntPtr owner,out IntPtr group,out IntPtr dacl,out IntPtr sacl,out IntPtr descriptor);
 [DllImport("advapi32.dll",SetLastError=true)] static extern uint SetSecurityInfo(SafeFileHandle h,uint kind,uint requested,IntPtr owner,IntPtr group,IntPtr dacl,IntPtr sacl);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetSecurityDescriptorControl(IntPtr descriptor,out ushort control,out uint revision);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr p);
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint attributes,creationLow,creationHigh,accessLow,accessHigh,writeLow,writeHigh,volume,sizeHigh,sizeLow,links,indexHigh,indexLow;}
 // Use the Win32 extended-length spelling only at the OS boundary. Scope and
 // reparse/alias comparisons below continue to use canonical ordinary paths.
 static string LongPath(string p){if(p.StartsWith(@"\\?\"))return p;return p.StartsWith(@"\\")?@"\\?\UNC\"+p.Substring(2):@"\\?\"+p;}
 static SafeFileHandle Open(string p,uint access,uint share,uint creation,uint flags){var h=CreateFile(LongPath(p),access,share,IntPtr.Zero,creation,flags,IntPtr.Zero);if(h.IsInvalid){int e=Marshal.GetLastWin32Error();h.Dispose();throw new System.ComponentModel.Win32Exception(e);}return h;}
 static Info Stat(SafeFileHandle h){Info i;if(!GetFileInformationByHandle(h,out i))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());return i;}
 static string Actual(SafeFileHandle h){var s=new StringBuilder(32768);uint n=GetFinalPathNameByHandle(h,s,(uint)s.Capacity,0);if(n==0||n>=s.Capacity)throw new Exception("PATH_UNPROVEN");string value=s.ToString();if(value.StartsWith(@"\\?\UNC\"))return @"\\"+value.Substring(8);return value.StartsWith(@"\\?\")?value.Substring(4):value;}
 static string Hash(Stream stream){stream.Position=0;using(var sha=SHA256.Create()){var hash=sha.ComputeHash(stream);stream.Position=0;return "sha256:"+BitConverter.ToString(hash).Replace("-","").ToLowerInvariant();}}
 static void Rename(SafeFileHandle handle,string target){byte[] name=Encoding.Unicode.GetBytes(LongPath(target));int offset=IntPtr.Size==8?20:12,size=offset+name.Length+2;IntPtr data=Marshal.AllocHGlobal(size);try{for(int i=0;i<size;i++)Marshal.WriteByte(data,i,0);Marshal.WriteInt32(data,offset-4,name.Length);Marshal.Copy(name,0,IntPtr.Add(data,offset),name.Length);if(!SetFileInformationByHandle(handle,3,data,(uint)size))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());}finally{Marshal.FreeHGlobal(data);}}
 static void DeleteOwn(SafeFileHandle handle){IntPtr data=Marshal.AllocHGlobal(4);try{Marshal.WriteInt32(data,1);if(!SetFileInformationByHandle(handle,4,data,4))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());}finally{Marshal.FreeHGlobal(data);}}
 static void PreserveSecurity(SafeFileHandle old,SafeFileHandle prepared){IntPtr owner,group,dacl,sacl,descriptor;uint code=GetSecurityInfo(old,1,7,out owner,out group,out dacl,out sacl,out descriptor);if(code!=0)throw new System.ComponentModel.Win32Exception((int)code);try{ushort control;uint revision;if(!GetSecurityDescriptorControl(descriptor,out control,out revision))throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());code=SetSecurityInfo(prepared,1,7|((control&0x1000)!=0?0x80000000u:0x20000000u),owner,group,dacl,IntPtr.Zero);if(code!=0)throw new System.ComponentModel.Win32Exception((int)code);}finally{LocalFree(descriptor);}}
 static int Main(string[] a){
  try{
   Console.OutputEncoding=new UTF8Encoding(false);
   // This helper targets the installed .NET Framework 4.x runtime. These are
   // process-local path parsing switches, not Windows/security policy changes.
   AppContext.SetSwitch("Switch.System.IO.UseLegacyPathHandling",false);
   AppContext.SetSwitch("Switch.System.IO.BlockLongPaths",false);
   if(a.Length==2&&a[0]=="--owner-process-info"){
    using(var owner=System.Diagnostics.Process.GetProcessById(int.Parse(a[1]))){Console.WriteLine("OWNER "+owner.Id+" "+owner.StartTime.ToUniversalTime().Ticks+" "+Convert.ToBase64String(Encoding.UTF8.GetBytes(owner.MainModule.FileName)));}return 0;
   }
   if(a.Length==4&&a[0]=="--owner-process-status"){
    try{using(var owner=System.Diagnostics.Process.GetProcessById(int.Parse(a[1]))){bool same=owner.StartTime.ToUniversalTime().Ticks.ToString()==a[2];Console.WriteLine(!same?"EXITED":String.Equals(owner.MainModule.FileName,Encoding.UTF8.GetString(Convert.FromBase64String(a[3])),StringComparison.OrdinalIgnoreCase)?"RUNNING":"UNKNOWN");}}
    catch(ArgumentException){Console.WriteLine("EXITED");}return 0;
   }
   if(a.Length==3&&a[0]=="--process-status"){
    try{using(var other=System.Diagnostics.Process.GetProcessById(int.Parse(a[1]))){bool same=other.StartTime.ToUniversalTime().Ticks.ToString()==a[2];Console.WriteLine(!same?"EXITED":String.Equals(other.MainModule.FileName,System.Reflection.Assembly.GetExecutingAssembly().Location,StringComparison.OrdinalIgnoreCase)?"RUNNING":"UNKNOWN");}}
    catch(ArgumentException){Console.WriteLine("EXITED");}
    return 0;
   }
   if(a.Length!=8)throw new Exception("INVALID_ARGUMENTS");
   string root=Path.GetFullPath(a[0]),relative=a[1],expected=a[2],action=a[3],target=Path.GetFullPath(Path.Combine(root,relative));
   if(action!="write"&&action!="delete"&&action!="discard"&&action!="restore")throw new Exception("INVALID_ACTION");
   if(action=="discard"&&!System.Text.RegularExpressions.Regex.IsMatch(relative,@"[.]cleanup-(held|prepared)[.][a-f0-9]{32}$"))throw new Exception("INVALID_DISCARD_PATH");
   if(expected!="absent"&&!System.Text.RegularExpressions.Regex.IsMatch(expected,@"^sha256:[a-f0-9]{64}$"))throw new Exception("INVALID_EXPECTED_HASH");
   if(action!="write"&&action!="restore"&&expected=="absent")throw new Exception("INVALID_DELETE");
   var drive=new DriveInfo(Path.GetPathRoot(root));if(drive.DriveType!=DriveType.Fixed||drive.DriveFormat!="NTFS")throw new Exception("UNSUPPORTED_FILESYSTEM");
   if(Path.IsPathRooted(relative)||!target.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))throw new Exception("PATH_ESCAPE");
   foreach(string component in relative.Split('\\','/'))if(component==".."||component==""||component.Contains(":"))throw new Exception("PATH_ESCAPE");
   byte[] next=action=="write"?File.ReadAllBytes(a[4]):null;
   if(next!=null){using(var bytes=new MemoryStream(next)){if(Hash(bytes)!=a[5])throw new Exception("OBJECT_CORRUPT");}}
   string temporary=Path.GetFullPath(Path.Combine(root,a[7])),holding=Path.GetFullPath(Path.Combine(root,a[6]));
   foreach(string reserved in new[]{temporary,holding})if(Path.GetDirectoryName(reserved)!=Path.GetDirectoryName(target)||reserved==target||!reserved.StartsWith(root.TrimEnd('\\')+"\\",StringComparison.OrdinalIgnoreCase))throw new Exception("INVALID_RESERVED_PATH");
   if(!System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(temporary),@"[.]cleanup-prepared[.][a-f0-9]{32}$")||!System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(holding),@"[.]cleanup-held[.][a-f0-9]{32}$"))throw new Exception("INVALID_RESERVED_PATH");
   var dirs=new List<SafeFileHandle>();
   try{
    string current=root;
    while(true){SafeFileHandle dir;try{dir=Open(current,0x80,1,3,0x02200000);}catch(System.ComponentModel.Win32Exception e){if(current==root||(e.NativeErrorCode!=2&&e.NativeErrorCode!=3))throw;Directory.CreateDirectory(current);dir=Open(current,0x80,1,3,0x02200000);}dirs.Add(dir);if((Stat(dir).attributes&0x400)!=0||!String.Equals(Actual(dir),current,StringComparison.OrdinalIgnoreCase))throw new Exception("REPARSE_OR_ALIAS");if(String.Equals(current,Path.GetDirectoryName(target),StringComparison.OrdinalIgnoreCase))break;string tail=Path.GetDirectoryName(target).Substring(current.Length).TrimStart('\\');current=Path.Combine(current,tail.Split('\\')[0]);}
    string restore=action=="restore"?Path.GetFullPath(Path.Combine(root,a[4])):null;
    if(restore!=null&&(Path.GetDirectoryName(restore)!=Path.GetDirectoryName(target)||restore==target||restore==holding||!System.Text.RegularExpressions.Regex.IsMatch(Path.GetFileName(restore),@"[.]cleanup-held[.][a-f0-9]{32}$")))throw new Exception("INVALID_RESTORE_PATH");
    using(var restoreHandle=restore==null?null:Open(restore,0x80010000,1,3,0x00200000))
    using(var prepared=action=="write"?Open(temporary,0xC00F0000,1,1,0x00200000):null){
     FileStream preparedStream=null;bool published=false;
     try{
      if(prepared!=null){preparedStream=new FileStream(prepared,FileAccess.ReadWrite);preparedStream.Write(next,0,next.Length);preparedStream.Flush(true);}
      FileStream restoreStream=null,originalStream=null;
      try{
       if(restoreHandle!=null){if((Stat(restoreHandle).attributes&(0x400|0x10|1))!=0||!String.Equals(Actual(restoreHandle),restore,StringComparison.OrdinalIgnoreCase))throw new Exception("UNSAFE_RESTORE_OBJECT");restoreStream=new FileStream(restoreHandle,FileAccess.Read);if(Hash(restoreStream)!=a[5])throw new Exception("OBJECT_CORRUPT");}
       using(var original=expected=="absent"?null:Open(target,0x80010000,1,3,0x00200000)){
        try{
         if(original!=null){var info=Stat(original);if((info.attributes&(0x400|0x10|1))!=0||!String.Equals(Actual(original),target,StringComparison.OrdinalIgnoreCase))throw new Exception("UNSAFE_OBJECT");originalStream=new FileStream(original,FileAccess.Read);if(Hash(originalStream)!=expected)throw new Exception("CONTENT_CONFLICT");if(action=="write"){if((info.attributes&~(2u|4u|32u|128u|256u|8192u))!=0)throw new Exception("UNSUPPORTED_ATTRIBUTES");PreserveSecurity(original,prepared);File.SetAttributes(temporary,(FileAttributes)info.attributes);}}
         Console.WriteLine("READY "+System.Diagnostics.Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks);Console.Out.Flush();if(Console.ReadLine()!="GO")throw new Exception("CANCELLED_BEFORE_MUTATION");
         if(action=="discard")DeleteOwn(original);
         else{
          if(original!=null){Rename(original,holding);Console.WriteLine("HELD");Console.Out.Flush();}
          if(action=="write"||action=="restore"){Rename(action=="write"?prepared:restoreHandle,target);published=true;Console.WriteLine("PUBLISHED");Console.Out.Flush();}
         }
        }finally{if(originalStream!=null)originalStream.Dispose();}
       }
      }finally{if(restoreStream!=null)restoreStream.Dispose();}
     }finally{if(prepared!=null&&!published)try{DeleteOwn(prepared);}catch{}if(preparedStream!=null)preparedStream.Dispose();}
    }
   }finally{foreach(var dir in dirs)dir.Dispose();}
   Console.WriteLine("DONE");return 0;
  }catch(Exception e){Console.Error.WriteLine(e.GetType().Name+": "+e.Message);return 2;}
 }
}
